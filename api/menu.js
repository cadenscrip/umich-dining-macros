const HALLS = {
  "Bursley": "bursley",
  "East Quad": "east-quad",
  "Markley": "markley",
  "Mosher-Jordan": "mosher-jordan",
  "North Quad": "north-quad",
  "South Quad": "south-quad",
  "Twigs at Oxford": "twigs-at-oxford",
  "Wolverine Village": "wolverine-village-dining-hall"
};

const BASE_URL = "https://dining.umich.edu/menus-locations/dining-halls";
const CACHE_HEADER = "public, s-maxage=300, stale-while-revalidate=600";

function decodeEntities(value) {
  const named = {
    amp: "&",
    apos: "'",
    copy: "©",
    gt: ">",
    hellip: "…",
    ldquo: "“",
    lsquo: "‘",
    lt: "<",
    mdash: "—",
    nbsp: " ",
    ndash: "–",
    quot: "\"",
    reg: "®",
    rdquo: "”",
    rsquo: "’",
    trade: "™"
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (code[0] !== "#") return named[code.toLowerCase()] || entity;
    const number = code[1].toLowerCase() === "x"
      ? parseInt(code.slice(2), 16)
      : parseInt(code.slice(1), 10);
    try {
      return Number.isFinite(number) ? String.fromCodePoint(number) : entity;
    } catch {
      return entity;
    }
  });
}

function textContent(html) {
  return decodeEntities(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
      .replace(/<[^>]*>/g, " ")
  ).replace(/\s+/g, " ").trim();
}

function numberFrom(pattern, text) {
  const match = text.match(pattern);
  if (!match) return null;
  const value = Number(match[1].replace(/,/g, ""));
  return match[0].includes("<") && value === 1 ? 0.5 : value;
}

function parseNutrition(text) {
  return {
    calories: numberFrom(/\bCalories\s*([0-9][0-9,]*)\b/i, text),
    fat: macroValue(/\bTotal\s+Fat\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*g\b/i, text),
    carbs: macroValue(/\bTotal\s+Carbohydrate\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*g\b/i, text),
    protein: macroValue(/\bProtein\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*g\b/i, text),
    servingSize: (text.match(/\bServing\s+Size\s*(.+?)\s*Amount\s+Per\s+Serving\b/i) || [])[1] || ""
  };
}

function macroValue(pattern, text) {
  const match = text.match(pattern);
  if (!match) return null;
  const value = Number(match[2].replace(/,/g, ""));
  return match[1] && value === 1 ? 0.5 : value;
}

function parseMenu(html, hall) {
  const items = [];
  const seen = new Set();
  const names = /<span\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bitem-name\b[^"']*["'])[^>]*>([\s\S]*?)<\/span\s*>/gi;
  let nameMatch;
  while ((nameMatch = names.exec(html))) {
    const name = textContent(nameMatch[1]);
    if (!name) continue;

    const nextName = names.lastIndex;
    const nextItemName = html.slice(nextName).search(/<span\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bitem-name\b[^"']*["'])/i);
    const end = nextItemName < 0 ? html.length : nextName + nextItemName;
    const itemSection = html.slice(nameMatch.index, end);
    const nutritionMatch = itemSection.match(/<div\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bnutrition\b[^"']*["'])[^>]*>([\s\S]*)/i);
    if (!nutritionMatch) continue;

    const factsText = textContent(nutritionMatch[1]);
    if (!/\bNutrition Facts\b/i.test(factsText)) continue;
    const nutrition = parseNutrition(factsText);
    if (["calories", "fat", "carbs", "protein"].some(key => nutrition[key] === null)) continue;

    const beforeItem = html.slice(0, nameMatch.index);
    const headings = [...beforeItem.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3\s*>/gi)];
    const heading = headings.length ? textContent(headings[headings.length - 1][1]) : "";
    let meal = "Sides";
    if (/^breakfast/i.test(heading)) meal = "Breakfast";
    else if (/^lunch/i.test(heading)) meal = "Lunch";
    else if (/^(dinner|late night)/i.test(heading)) meal = "Dinner";

    const key = `${hall}|${meal}|${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      id: `${HALLS[hall]}-${items.length}`,
      name,
      hall,
      meal,
      category: meal,
      calories: nutrition.calories,
      protein: nutrition.protein,
      carbs: nutrition.carbs,
      fat: nutrition.fat,
      servingSize: nutrition.servingSize,
      source: "live"
    });
  }
  return items;
}

async function fetchHall(hall, date) {
  const url = `${BASE_URL}/${HALLS[hall]}/?menuDate=${encodeURIComponent(date)}`;
  const response = await fetch(url, {
    headers: {
      "Accept": "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9",
      "User-Agent": "MaizeMacros/1.0 (student dining tracker)"
    },
    signal: AbortSignal.timeout(9000)
  });
  if (!response.ok) {
    throw new Error(`${hall}: U-M returned HTTP ${response.status}.`);
  }
  const html = await response.text();
  if (/cf-chl-|checking your browser|just a moment/i.test(html)) {
    throw new Error(`${hall}: U-M's website returned a browser security check.`);
  }
  const items = parseMenu(html, hall);
  if (!items.length) {
    throw new Error(`${hall}: no menu items with complete nutrition facts were found.`);
  }
  return items;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Use a GET request for menu data." });
  }

  const date = typeof req.query.date === "string"
    ? req.query.date
    : new Date().toISOString().slice(0, 10);
  const requestedHall = typeof req.query.hall === "string" ? req.query.hall : "all";
  if (!validDate(date)) {
    return res.status(400).json({ error: "Date must use the YYYY-MM-DD format." });
  }
  if (requestedHall !== "all" && !Object.prototype.hasOwnProperty.call(HALLS, requestedHall)) {
    return res.status(400).json({ error: "Choose a listed U-M dining hall." });
  }

  const halls = requestedHall === "all" ? Object.keys(HALLS) : [requestedHall];
  const results = await Promise.allSettled(halls.map(hall => fetchHall(hall, date)));
  const items = [];
  const warnings = [];
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result.status === "fulfilled") items.push(...result.value);
    else warnings.push(result.reason instanceof Error ? result.reason.message : `${halls[index]}: menu unavailable.`);
  }

  if (!items.length) {
    return res.status(502).json({
      error: warnings.join(" ") || "U-M's menu is temporarily unavailable."
    });
  }

  res.setHeader("Cache-Control", CACHE_HEADER);
  return res.status(200).json({
    date,
    items,
    warnings,
    source: `${BASE_URL}/`
  });
};
