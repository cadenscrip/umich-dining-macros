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
    micros: parseMicronutrients(text),
    servingSize: (text.match(/\bServing\s+Size\s*(.+?)\s*Amount\s+Per\s+Serving\b/i) || [])[1] || ""
  };
}

function macroValue(pattern, text) {
  const match = text.match(pattern);
  if (!match) return null;
  const value = Number(match[2].replace(/,/g, ""));
  return match[1] && value === 1 ? 0.5 : value;
}

function normalizeMassUnit(unit) {
  const normalized = String(unit || "").trim().toLowerCase().replace(/[µμ]/g, "u");
  if (["g", "gram", "grams"].includes(normalized)) return "g";
  if (["mg", "milligram", "milligrams"].includes(normalized)) return "mg";
  if (["ug", "mcg", "microgram", "micrograms"].includes(normalized)) return "mcg";
  return null;
}

function convertMass(value, sourceUnit, targetUnit) {
  const source = normalizeMassUnit(sourceUnit);
  if (!source) return 0;
  const gramsPerUnit = { g: 1, mg: 0.001, mcg: 0.000001 };
  return value * gramsPerUnit[source] / gramsPerUnit[targetUnit];
}

const MICRO_NUTRIENT_PATTERNS = [
  ["fiber", /\bDietary\s+Fiber\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "g"],
  ["sugar", /\bTotal\s+Sugars?\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "g"],
  ["saturatedFat", /\bSaturated\s+Fat\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "g"],
  ["sodium", /\bSodium\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mg"],
  ["potassium", /\bPotassium\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mg"],
  ["calcium", /\bCalcium\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mg"],
  ["iron", /\bIron\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mg"],
  ["vitaminD", /\bVitamin\s+D\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mcg"],
  ["vitaminC", /\bVitamin\s+C\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mg"],
  ["magnesium", /\bMagnesium\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mg"],
  ["zinc", /\bZinc\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mg"],
  ["vitaminB12", /\bVitamin\s+B-?12\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b/i, "mcg"]
];

function parseMicronutrients(text) {
  return Object.fromEntries(MICRO_NUTRIENT_PATTERNS.map(([key, pattern, targetUnit]) => {
    const match = text.match(pattern);
    if (!match) return [key, 0];
    let value = Number(match[2].replace(/,/g, ""));
    if (match[1] && value === 1) value = 0.5;
    return [key, convertMass(value, match[3], targetUnit)];
  }));
}

function canonicalMeal(value) {
  const meal = value.trim().toLowerCase();
  if (meal.startsWith("breakfast") || meal.startsWith("brunch")) return "Breakfast";
  if (meal.startsWith("lunch")) return "Lunch";
  if (meal.startsWith("dinner") || meal.startsWith("late night")) return "Dinner";
  return value.trim();
}

function parseClock(value) {
  const match = value.match(/(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)/i);
  if (!match) return null;
  let hour = Number(match[1]) % 12;
  if (match[3].toLowerCase().startsWith("p")) hour += 12;
  return hour * 60 + Number(match[2] || 0);
}

function parseHours(html) {
  const list = html.match(/<ul\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bcalhours\b[^"']*["'])[^>]*>([\s\S]*?)<\/ul\s*>/i);
  if (!list) return [];
  const hours = [];
  for (const match of list[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi)) {
    const titleMatch = match[1].match(/<span\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bcalhours-title\b[^"']*["'])[^>]*>([\s\S]*?)<\/span\s*>/i);
    const timesMatch = match[1].match(/<span\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bcalhours-times\b[^"']*["'])[^>]*>([\s\S]*?)<\/span\s*>/i);
    if (!titleMatch || !timesMatch) continue;
    const title = textContent(titleMatch[1]);
    const timeText = textContent(timesMatch[1]).replace(/[–—‑]/g, "-");
    const range = timeText.match(/(.+?)\s*-\s*(.+)/);
    if (!range) continue;
    const start = parseClock(range[1]);
    const end = parseClock(range[2]);
    if (start === null || end === null) continue;
    hours.push({ meal: canonicalMeal(title), start, end, display: timeText });
  }
  return hours;
}

function isHallClosed(html) {
  const list = html.match(/<ul\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bcalhours\b[^"']*["'])[^>]*>([\s\S]*?)<\/ul\s*>/i);
  return Boolean(list && /<li\b[^>]*>\s*Closed\s*<\/li\s*>/i.test(list[1]));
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
    const mealHeading = headings.length ? headings[headings.length - 1] : null;
    const heading = mealHeading ? textContent(mealHeading[1]) : "";
    const mealHeadingIndex = mealHeading ? mealHeading.index : -1;
    const stationHeadings = [...beforeItem.matchAll(/<h4\b[^>]*>([\s\S]*?)<\/h4\s*>/gi)]
      .filter(match => match.index > mealHeadingIndex);
    const station = stationHeadings.length
      ? textContent(stationHeadings[stationHeadings.length - 1][1])
      : "Other";
    const meal = canonicalMeal(heading || "Sides");

    const key = `${hall}|${meal}|${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      id: `${HALLS[hall]}-${items.length}`,
      name,
      hall,
      meal,
      category: meal,
      station,
      calories: nutrition.calories,
      protein: nutrition.protein,
      carbs: nutrition.carbs,
      fat: nutrition.fat,
      micros: nutrition.micros,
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
      "User-Agent": "MaizeCal/1.0 (student dining tracker)"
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
  return {
    items: parseMenu(html, hall),
    hours: parseHours(html),
    closed: isHallClosed(html)
  };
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
  const forceRefresh = req.query.refresh === "1";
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
  const hallData = {};
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    const hall = halls[index];
    if (result.status === "fulfilled") {
      hallData[hall] = result.value;
      items.push(...result.value.items);
      if (!result.value.closed && !result.value.items.length) warnings.push(`${hall}: no menu items with complete nutrition facts were found.`);
      if (!result.value.closed && !result.value.hours.length) warnings.push(`${hall}: opening hours were not listed on the dining page.`);
    } else {
      const message = result.reason instanceof Error ? result.reason.message : `${hall}: menu unavailable.`;
      hallData[hall] = { items: [], hours: [], error: message };
      warnings.push(message);
    }
  }

  if (Object.values(hallData).every(hall => hall.error)) {
    return res.status(502).json({
      error: warnings.join(" ") || "U-M's menu is temporarily unavailable."
    });
  }

  res.setHeader("Cache-Control", forceRefresh ? "no-store" : CACHE_HEADER);
  return res.status(200).json({
    date,
    items,
    halls: hallData,
    warnings,
    source: `${BASE_URL}/`
  });
};
