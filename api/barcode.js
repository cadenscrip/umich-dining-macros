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
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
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
    clearTimeout(timeoutId);
  }
}

async function findOpenFoodFacts(codes) {
  let httpStatus = null;
  let error = "No matching product in Open Food Facts.";
  for (const version of ["v2", "v0"]) {
    const results = await Promise.all(codes.map(async code => {
      const fields = "product_name,product_name_en,generic_name,generic_name_en,brands,serving_size,serving_quantity,serving_quantity_unit,nutriments,code";
      const url = `${OPEN_FOOD_FACTS_URL}/${version}/product/${encodeURIComponent(code)}.json?fields=${encodeURIComponent(fields)}`;
      const response = await fetchJson(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "MaizeCal/1.0 (U-M dining nutrition tracker)"
        }
      });
      if (response.status !== null) httpStatus = response.status;
      if (response.error) error = response.error;
      const body = response.data;
      if (Number(body?.status) !== 1 || !body?.product) return null;
      return normalizeOpenFoodFactsProduct(body.product, code);
    }));
    const item = results.find(Boolean);
    if (item) return { item, httpStatus, error: null };
  }
  return { item: null, httpStatus, error };
}

async function findUsdaProduct(codes, apiKey) {
  let httpStatus = null;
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
    if (response.status !== null) httpStatus = response.status;
    if (response.error) return { code, error: response.error, status: response.status };
    const foods = Array.isArray(response.data?.foods) ? response.data.foods : [];
    const matchingFood = foods.find(food => String(food.gtinUpc || "").replace(/\D/g, "") === code);
    const item = matchingFood ? normalizeUsdaFood(matchingFood) : null;
    return { code, item, error: null, status: response.status };
  }));
  const match = results.find(result => result.item);
  if (match) return { item: match.item, httpStatus: match.status, error: null };
  const failure = results.find(result => result.error);
  return {
    item: null,
    httpStatus: failure?.status ?? httpStatus,
    error: failure?.error || "No exact GTIN/UPC match in USDA FoodData Central."
  };
}

function responseBody({ found, source, codeTried, httpStatus, error, item }) {
  return { found, source, codeTried, httpStatus, error, item };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json(responseBody({
      found: false, source: "None", codeTried: [], httpStatus: 405,
      error: "Use a GET request for barcode lookup.", item: null
    }));
  }

  const rawCode = typeof req.query?.code === "string" ? req.query.code : "";
  const codes = candidateCodes(rawCode).filter(Boolean);
  if (!codes.length) {
    return res.status(400).json(responseBody({
      found: false, source: "None", codeTried: [], httpStatus: 400,
      error: "The barcode must contain at least one digit.", item: null
    }));
  }
  if (codes.some(code => code.length > 32)) {
    return res.status(400).json(responseBody({
      found: false, source: "None", codeTried: codes, httpStatus: 400,
      error: "The barcode is too long to look up.", item: null
    }));
  }

  const offResult = await findOpenFoodFacts(codes);
  if (offResult.item) {
    return res.status(200).json(responseBody({
      found: true, source: "Open Food Facts", codeTried: codes,
      httpStatus: offResult.httpStatus, error: null, item: offResult.item
    }));
  }

  const apiKey = process.env.USDA_API_KEY;
  if (!apiKey) {
    return res.status(200).json(responseBody({
      found: false, source: "None", codeTried: codes,
      httpStatus: 503,
      error: `${offResult.error} USDA fallback is unavailable because USDA_API_KEY is not configured.`,
      item: null
    }));
  }

  const usdaResult = await findUsdaProduct(codes, apiKey);
  if (usdaResult.item) {
    return res.status(200).json(responseBody({
      found: true, source: "USDA", codeTried: codes,
      httpStatus: usdaResult.httpStatus, error: null, item: usdaResult.item
    }));
  }
  return res.status(200).json(responseBody({
    found: false, source: "None", codeTried: codes,
    httpStatus: usdaResult.httpStatus ?? offResult.httpStatus,
    error: `${offResult.error} ${usdaResult.error}`,
    item: null
  }));
};
