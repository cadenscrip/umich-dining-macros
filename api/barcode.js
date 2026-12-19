const OPEN_FOOD_FACTS_URL = "https://world.openfoodfacts.org/api";
const USDA_SEARCH_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";
const REQUEST_TIMEOUT_MS = 3500;
const MACRO_NUTRIENTS = { calories: 1008, protein: 1003, carbs: 1005, fat: 1004 };
const MICRONUTRIENTS = [
  { key: "fiber", id: 1079, unit: "g", offNames: ["fiber"], offUnit: "g" },
  { key: "sugar", id: 2000, unit: "g", offNames: ["sugars", "sugar"], offUnit: "g" },
  { key: "saturatedFat", id: 1258, unit: "g", offNames: ["saturated-fat", "saturated_fat"], offUnit: "g" },
  { key: "sodium", id: 1093, unit: "mg", offNames: ["sodium"], offUnit: "g" },
  { key: "potassium", id: 1092, unit: "mg", offNames: ["potassium"], offUnit: "mg" },
  { key: "calcium", id: 1087, unit: "mg", offNames: ["calcium"], offUnit: "mg" },
  { key: "iron", id: 1089, unit: "mg", offNames: ["iron"], offUnit: "mg" },
  { key: "vitaminD", id: 1114, unit: "mcg", offNames: ["vitamin-d", "vitamin_d"], offUnit: "mcg" },
  { key: "vitaminC", id: 1162, unit: "mg", offNames: ["vitamin-c", "vitamin_c"], offUnit: "mg" },
  { key: "magnesium", id: 1090, unit: "mg", offNames: ["magnesium"], offUnit: "mg" },
  { key: "zinc", id: 1095, unit: "mg", offNames: ["zinc"], offUnit: "mg" },
  { key: "vitaminB12", id: 1178, unit: "mcg", offNames: ["vitamin-b12", "vitamin_b12"], offUnit: "mcg" }
];
const USDA_UNITS = { g: 1, mg: 0.001, mcg: 0.000001 };

function validNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function normalizeUnit(unit) {
  const value = String(unit || "").trim().toLowerCase().replace(/[µμ]/g, "u");
  if (["g", "gram", "grams"].includes(value)) return "g";
  if (["mg", "milligram", "milligrams"].includes(value)) return "mg";
  if (["ug", "mcg", "microgram", "micrograms"].includes(value)) return "mcg";
  return null;
}

function convertMass(value, sourceUnit, targetUnit) {
  const number = validNumber(value);
  if (number === null) return 0;
  const source = normalizeUnit(sourceUnit);
  if (!source) return number;
  return number * USDA_UNITS[source] / USDA_UNITS[targetUnit];
}

function emptyMicronutrients() {
  return Object.fromEntries(MICRONUTRIENTS.map(({ key }) => [key, 0]));
}

function readNutrient(nutrients, keys) {
  if (!nutrients || typeof nutrients !== "object") return null;
  for (const key of keys) {
    const value = validNumber(nutrients[key]);
    if (value !== null) return value;
  }
  return null;
}

function macrosAtSuffix(nutriments, suffix) {
  let calories = readNutrient(nutriments, ["energy-kcal_" + suffix]);
  if (calories === null) {
    const kilojoules = readNutrient(nutriments, ["energy-kj_" + suffix]);
    if (kilojoules !== null) calories = kilojoules / 4.184;
  }
  if (calories === null && suffix === "100g") {
    calories = readNutrient(nutriments, ["energy-kcal_value"]);
  }
  return {
    calories,
    protein: readNutrient(nutriments, ["proteins_" + suffix]),
    carbs: readNutrient(nutriments, ["carbohydrates_" + suffix]),
    fat: readNutrient(nutriments, ["fat_" + suffix])
  };
}

function completeMacros(macros) {
  return Object.values(macros).every(value => value !== null && Number.isFinite(value));
}

function servingGrams(product) {
  const quantity = validNumber(product.serving_quantity);
  const unit = String(product.serving_quantity_unit || "").toLowerCase();
  if (quantity !== null && ["g", "gram", "grams"].includes(unit)) return quantity;
  const match = String(product.serving_size || "").match(/^\s*(\d+(?:\.\d+)?)\s*(?:g|grams?)\b/i);
  return match ? Number(match[1]) : null;
}

function offMicronutrients(nutriments, suffix, gramsPerServing) {
  const micros = emptyMicronutrients();
  for (const { key, unit, offNames, offUnit } of MICRONUTRIENTS) {
    for (const name of offNames) {
      let value = readNutrient(nutriments, [name + "_" + suffix]);
      let sourceUnit = nutriments[name + "_unit"] || offUnit;
      if (value === null && suffix === "serving" && gramsPerServing) {
        value = readNutrient(nutriments, [name + "_100g"]);
        if (value !== null) value *= gramsPerServing / 100;
      }
      if (value !== null) {
        micros[key] = convertMass(value, sourceUnit, unit);
        break;
      }
    }
  }
  return micros;
}

function normalizeOpenFoodFactsProduct(product, code) {
  if (!product || typeof product !== "object" || Array.isArray(product)) return null;
  const name = String(product.product_name_en || product.product_name || product.generic_name_en || product.generic_name || "").trim();
  const nutriments = product.nutriments;
  if (!name || !nutriments || typeof nutriments !== "object") return null;

  const perServing = macrosAtSuffix(nutriments, "serving");
  const per100g = macrosAtSuffix(nutriments, "100g");
  const suffix = completeMacros(perServing) ? "serving" : completeMacros(per100g) ? "100g" : null;
  if (!suffix) return null;
  const serving = suffix === "serving";
  const label = String(product.serving_size || "").trim();
  const sizeMatch = label.match(/^\s*(\d+(?:\.\d+)?)\s*(g|grams?|ml|milliliters?)\b/i);
  return {
    name,
    brand: String(product.brands || "").trim(),
    code: String(product.code || code),
    servingSize: serving ? (sizeMatch ? Number(sizeMatch[1]) : 1) : 100,
    servingUnit: serving ? (sizeMatch ? sizeMatch[2].toLowerCase().startsWith("g") ? "g" : "ml" : "serving") : "g",
    servingLabel: serving ? label || "1 serving" : "100 g",
    ...(serving ? perServing : per100g),
    micros: offMicronutrients(nutriments, suffix, serving ? servingGrams(product) : null),
    source: "Open Food Facts"
  };
}

function nutrientFromFood(food, id) {
  const nutrients = Array.isArray(food.foodNutrients) ? food.foodNutrients : [];
  return nutrients.find(item => Number(item.nutrientId || item.nutrient?.id) === id) || null;
}

function macrosFromUsdaFood(food) {
  const labels = food.labelNutrients;
  if (labels && typeof labels === "object") {
    const values = {
      calories: validNumber(labels.calories?.value),
      protein: validNumber(labels.protein?.value),
      carbs: validNumber(labels.carbohydrates?.value),
      fat: validNumber(labels.fat?.value)
    };
    if (Object.values(values).every(value => value !== null)) return { values, perServing: true };
  }
  const values = {};
  for (const [key, id] of Object.entries(MACRO_NUTRIENTS)) {
    const nutrient = nutrientFromFood(food, id);
    values[key] = nutrient ? validNumber(nutrient.value ?? nutrient.amount) : null;
  }
  return Object.values(values).every(value => value !== null)
    ? { values, perServing: false }
    : null;
}

function microsFromUsdaFood(food, perServing) {
  const micros = emptyMicronutrients();
  const labels = food.labelNutrients || {};
  for (const { key, id, unit } of MICRONUTRIENTS) {
    if (perServing) {
      const label = labels[key] || (key === "sugar" ? labels.sugars : null);
      const value = validNumber(typeof label === "object" ? label.value : label);
      if (value !== null) {
        micros[key] = value;
        continue;
      }
    }
    const nutrient = nutrientFromFood(food, id);
    if (!nutrient) continue;
    micros[key] = convertMass(
      nutrient.value ?? nutrient.amount,
      nutrient.unitName || nutrient.nutrient?.unitName,
      unit
    );
  }
  return micros;
}

function normalizeUsdaFood(food) {
  if (!food || typeof food !== "object") return null;
  const name = String(food.description || "").trim();
  const nutrition = macrosFromUsdaFood(food);
  if (!name || !nutrition) return null;
  const usesLabelServing = nutrition.perServing;
  const servingSize = usesLabelServing ? validNumber(food.servingSize) : 100;
  return {
    name,
    brand: String(food.brandOwner || food.brandName || food.subbrand || "").trim(),
    code: String(food.gtinUpc || "").replace(/\D/g, ""),
    servingSize: servingSize || (usesLabelServing ? 1 : 100),
    servingUnit: String(usesLabelServing ? food.servingSizeUnit || "serving" : "g").trim(),
    servingLabel: usesLabelServing
      ? `${servingSize || 1} ${String(food.servingSizeUnit || "serving").trim()}`.trim()
      : "100 g",
    ...nutrition.values,
    micros: microsFromUsdaFood(food, usesLabelServing),
    source: "USDA"
  };
}

function candidateCodes(rawCode) {
  const code = String(rawCode || "").replace(/\D/g, "");
  const candidates = [code];
  if (/^\d{12}$/.test(code)) candidates.push("0" + code);
  else if (/^0\d{12}$/.test(code)) candidates.push(code.slice(1));
  return [...new Set(candidates)];
}

async function fetchJson(url, options) {
  let timeoutId;
  try {
    const controller = new AbortController();
    timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      return { data: null, status: response.status, error: "The lookup service returned a non-JSON response." };
    }
    if (!response.ok) {
      return { data, status: response.status, error: `The lookup service returned HTTP ${response.status}.` };
    }
    return { data, status: response.status, error: null };
  } catch (error) {
    const timedOut = error?.name === "AbortError";
    return {
      data: null,
      status: null,
      error: timedOut ? "The lookup request timed out." : "The lookup service could not be reached."
    };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function findOpenFoodFacts(codes) {
  let offStatus = null;
  let error = "No matching product in Open Food Facts.";
  for (const version of ["v2", "v0"]) {
    const results = await Promise.all(codes.map(async code => {
      const url = `${OPEN_FOOD_FACTS_URL}/${version}/product/${encodeURIComponent(code)}.json`;
      const response = await fetchJson(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "MaizeCal/1.0 (U-M dining nutrition tracker)"
        }
      });
      if (response.error) return { code, status: response.status, error: response.error, item: null };
      const body = response.data;
      if (Number(body?.status) !== 1 || !body?.product) {
        return { code, status: response.status, error: null, item: null };
      }
      return {
        code,
        status: response.status,
        error: null,
        item: normalizeOpenFoodFactsProduct(body.product, code)
      };
    }));
    for (const result of results) {
      if (result.status !== null) offStatus = result.status;
      if (result.error) error = result.error;
    }
    const match = results.find(result => result.item);
    if (match) return { item: match.item, offStatus: match.status, error: null };
  }
  return { item: null, offStatus, error };
}

async function findUsdaProduct(codes, apiKey) {
  let usdaStatus = null;
  const results = await Promise.all(codes.map(async code => {
    const url = new URL(USDA_SEARCH_URL);
    url.searchParams.set("api_key", apiKey);
    const response = await fetchJson(url.toString(), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "MaizeCal/1.0 (U-M dining nutrition tracker)"
      },
      body: JSON.stringify({ query: code, dataType: ["Branded"], pageSize: 50, pageNumber: 1 })
    });
    if (response.status !== null) usdaStatus = response.status;
    if (response.error) return { code, error: response.error, status: response.status };
    const foods = Array.isArray(response.data?.foods) ? response.data.foods : [];
    const matchingFood = foods.find(food => String(food.gtinUpc || "").replace(/\D/g, "") === code);
    const item = matchingFood ? normalizeUsdaFood(matchingFood) : null;
    return {
      code,
      item,
      error: matchingFood && !item
        ? "USDA matched the GTIN/UPC but did not provide complete macros."
        : null,
      status: response.status
    };
  }));
  const match = results.find(result => result.item);
  if (match) return { item: match.item, usdaStatus: match.status, error: null };
  const failure = results.find(result => result.error);
  return {
    item: null,
    usdaStatus: failure?.status ?? usdaStatus,
    error: failure?.error || "No exact GTIN/UPC match in USDA FoodData Central."
  };
}

function responseBody({
  found,
  source,
  candidatesTried,
  offStatus,
  usdaStatus,
  usdaConfigured,
  error,
  item
}) {
  const httpStatus = usdaStatus ?? offStatus;
  return {
    found,
    source,
    candidatesTried,
    offStatus,
    usdaStatus,
    usdaConfigured,
    error,
    item,
    codeTried: candidatesTried,
    httpStatus
  };
}

module.exports = async function handler(req, res) {
  try {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const query = req?.query || {};
    if (query.ping === "1") {
      return res.status(200).json({
        ok: true,
        route: "/api/barcode"
      });
    };

    const usdaConfigured = Boolean(process.env.USDA_API_KEY);
    if (req?.method !== "GET") {
      return res.status(200).json(responseBody({
        found: false, source: "None", candidatesTried: [], offStatus: null,
        usdaStatus: null, usdaConfigured,
        error: "Use a GET request for barcode lookup.", item: null
      }));
    }

    const rawCode = typeof query.code === "string" ? query.code : "";
    const codes = candidateCodes(rawCode).filter(Boolean);
    if (!codes.length) {
      return res.status(200).json(responseBody({
        found: false, source: "None", candidatesTried: [], offStatus: null,
        usdaStatus: null, usdaConfigured,
        error: "The barcode must contain at least one digit.", item: null
      }));
    }
    if (codes.some(code => code.length > 32)) {
      return res.status(200).json(responseBody({
        found: false, source: "None", candidatesTried: codes, offStatus: null,
        usdaStatus: null, usdaConfigured,
        error: "The barcode is too long to look up.", item: null
      }));
    }

    const offResult = await findOpenFoodFacts(codes);
    if (offResult.item) {
      return res.status(200).json(responseBody({
        found: true, source: "Open Food Facts", candidatesTried: codes,
        offStatus: offResult.offStatus, usdaStatus: null, usdaConfigured,
        error: null, item: offResult.item
      }));
    }

    const apiKey = process.env.USDA_API_KEY;
    if (!apiKey) {
      console.error("USDA_API_KEY is missing; the USDA barcode fallback is not configured.");
      return res.status(200).json(responseBody({
        found: false, source: "None", candidatesTried: codes,
        offStatus: offResult.offStatus, usdaStatus: null, usdaConfigured: false,
        error: `${offResult.error} USDA fallback is unavailable because USDA_API_KEY is not configured.`,
        item: null
      }));
    }

    const usdaResult = await findUsdaProduct(codes, apiKey);
    if (usdaResult.item) {
      return res.status(200).json(responseBody({
        found: true, source: "USDA", candidatesTried: codes,
        offStatus: offResult.offStatus, usdaStatus: usdaResult.usdaStatus,
        usdaConfigured, error: null, item: usdaResult.item
      }));
    }
    return res.status(200).json(responseBody({
      found: false, source: "None", candidatesTried: codes,
      offStatus: offResult.offStatus, usdaStatus: usdaResult.usdaStatus,
      usdaConfigured,
      error: `${offResult.error} ${usdaResult.error}`,
      item: null
    }));
  } catch (error) {
    console.error("Barcode API handler failed:", error);
    const message = error instanceof Error ? error.message : String(error || "Unknown barcode API error.");
    return res.status(500).json({ error: message });
  }
}
