const USDA_SEARCH_URL = "https://api.nal.usda.gov/fdc/v1/foods/search";
const OPEN_FOOD_FACTS_SEARCH_URL = "https://world.openfoodfacts.org/cgi/search.pl";
const DATA_TYPE_ORDER = ["Foundation", "SR Legacy", "Branded"];
const DATA_TYPE_PRIORITY = new Map(DATA_TYPE_ORDER.map((type, index) => [type, index]));
const NUTRIENT_IDS = { calories: 1008, protein: 1003, carbs: 1005, fat: 1004 };
const MICRONUTRIENTS = [
  { key: "fiber", id: 1079, unit: "g", labelKeys: ["fiber"], offNames: ["fiber"], offUnit: "g" },
  { key: "sugar", id: 2000, unit: "g", labelKeys: ["sugars", "sugar"], offNames: ["sugars", "sugar"], offUnit: "g" },
  { key: "saturatedFat", id: 1258, unit: "g", labelKeys: ["saturatedFat", "saturatedFattyAcids"], offNames: ["saturated-fat", "saturated_fat"], offUnit: "g" },
  { key: "sodium", id: 1093, unit: "mg", labelKeys: ["sodium"], offNames: ["sodium"], offUnit: "g" },
  { key: "potassium", id: 1092, unit: "mg", labelKeys: ["potassium"], offNames: ["potassium"], offUnit: "mg" },
  { key: "calcium", id: 1087, unit: "mg", labelKeys: ["calcium"], offNames: ["calcium"], offUnit: "mg" },
  { key: "iron", id: 1089, unit: "mg", labelKeys: ["iron"], offNames: ["iron"], offUnit: "mg" },
  { key: "vitaminD", id: 1114, unit: "mcg", labelKeys: ["vitaminD", "vitamin_d"], offNames: ["vitamin-d", "vitamin_d"], offUnit: "mcg" },
  { key: "vitaminC", id: 1162, unit: "mg", labelKeys: ["vitaminC", "vitamin_c"], offNames: ["vitamin-c", "vitamin_c"], offUnit: "mg" },
  { key: "magnesium", id: 1090, unit: "mg", labelKeys: ["magnesium"], offNames: ["magnesium"], offUnit: "mg" },
  { key: "zinc", id: 1095, unit: "mg", labelKeys: ["zinc"], offNames: ["zinc"], offUnit: "mg" },
  { key: "vitaminB12", id: 1178, unit: "mcg", labelKeys: ["vitaminB12", "vitamin_b12"], offNames: ["vitamin-b12", "vitamin_b12"], offUnit: "mcg" }
];
const REQUIRED_RESULT_COUNT = 5;

function validNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function normalizeMassUnit(unit) {
  const normalized = String(unit || "").trim().toLowerCase().replace(/[µμ]/g, "u");
  if (["g", "gram", "grams"].includes(normalized)) return "g";
  if (["mg", "milligram", "milligrams"].includes(normalized)) return "mg";
  if (["ug", "mcg", "microgram", "micrograms"].includes(normalized)) return "mcg";
  return null;
}

function convertMass(value, sourceUnit, targetUnit) {
  const number = validNumber(value);
  if (number === null) return 0;
  if (!sourceUnit) return number;
  const source = normalizeMassUnit(sourceUnit);
  if (!source) return 0;
  const gramsPerUnit = { g: 1, mg: 0.001, mcg: 0.000001 };
  return number * gramsPerUnit[source] / gramsPerUnit[targetUnit];
}

function emptyMicronutrients() {
  return Object.fromEntries(MICRONUTRIENTS.map(({ key }) => [key, 0]));
}

function micronutrientsFromFood(food) {
  const nutrients = Array.isArray(food.foodNutrients) ? food.foodNutrients : [];
  return Object.fromEntries(MICRONUTRIENTS.map(({ key, id, unit }) => {
    const nutrient = nutrients.find(item => Number(item.nutrientId) === id);
    return [key, convertMass(
      nutrient && (nutrient.value ?? nutrient.amount),
      nutrient && nutrient.unitName,
      unit
    )];
  }));
}

function micronutrientsFromLabels(labels) {
  const micros = emptyMicronutrients();
  if (!labels || typeof labels !== "object") return micros;
  for (const { key, labelKeys } of MICRONUTRIENTS) {
    for (const labelKey of labelKeys) {
      const label = labels[labelKey];
      if (label === undefined || label === null) continue;
      const value = validNumber(typeof label === "object" ? label.value : label);
      if (value !== null) {
        micros[key] = value;
        break;
      }
    }
  }
  return micros;
}

function micronutrientsFromOpenFoodFacts(nutrients) {
  const micros = emptyMicronutrients();
  for (const { key, unit, offNames, offUnit } of MICRONUTRIENTS) {
    for (const name of offNames) {
      const value = validNumber(nutrients[name + "_100g"]);
      if (value === null) continue;
      micros[key] = convertMass(value, nutrients[name + "_unit"] || offUnit, unit);
      break;
    }
  }
  return micros;
}

function nutrientsFromFood(food) {
  const nutrients = Array.isArray(food.foodNutrients) ? food.foodNutrients : [];
  const values = {};
  for (const [name, nutrientId] of Object.entries(NUTRIENT_IDS)) {
    const nutrient = nutrients.find(item => Number(item.nutrientId) === nutrientId);
    values[name] = nutrient ? validNumber(nutrient.value ?? nutrient.amount) : null;
  }
  return Object.values(values).every(value => value !== null) ? values : null;
}

function nutrientsFromLabel(food) {
  const labels = food.labelNutrients;
  if (!labels || typeof labels !== "object") return null;
  const values = {
    calories: validNumber(labels.calories && labels.calories.value),
    protein: validNumber(labels.protein && labels.protein.value),
    carbs: validNumber(labels.carbohydrates && labels.carbohydrates.value),
    fat: validNumber(labels.fat && labels.fat.value)
  };
  return Object.values(values).every(value => value !== null) ? values : null;
}

function normalizeUsdaFood(food) {
  if (!food || !DATA_TYPE_PRIORITY.has(food.dataType)) return null;

  const labelValues = food.dataType === "Branded" ? nutrientsFromLabel(food) : null;
  const values = labelValues || nutrientsFromFood(food);
  if (!values) return null;

  const name = String(food.description || "").trim();
  if (!name) return null;
  const usesLabelServing = Boolean(labelValues);
  const servingSize = usesLabelServing ? validNumber(food.servingSize) : null;
  return {
    name,
    brand: String(food.brandOwner || food.brandName || food.subbrand || "").trim(),
    servingSize: servingSize || (usesLabelServing ? 1 : 100),
    servingUnit: String(usesLabelServing ? food.servingSizeUnit || "serving" : "g").trim(),
    calories: values.calories,
    protein: values.protein,
    carbs: values.carbs,
    fat: values.fat,
    micros: usesLabelServing
      ? micronutrientsFromLabels(food.labelNutrients)
      : micronutrientsFromFood(food),
    source: "USDA"
  };
}

function normalizeOpenFoodFactsFood(product) {
  if (!product || product.lang !== "en") return null;
  const nutrients = product.nutriments;
  if (!nutrients || typeof nutrients !== "object") return null;

  const values = {
    calories: validNumber(nutrients["energy-kcal_100g"]),
    protein: validNumber(nutrients.proteins_100g),
    carbs: validNumber(nutrients.carbohydrates_100g),
    fat: validNumber(nutrients.fat_100g)
  };
  const name = String(product.product_name_en || product.product_name || "").trim();
  if (!name || !Object.values(values).every(value => value !== null)) return null;

  return {
    name,
    brand: String(product.brands || "").trim(),
    servingSize: 100,
    servingUnit: "g",
    calories: values.calories,
    protein: values.protein,
    carbs: values.carbs,
    fat: values.fat,
    micros: micronutrientsFromOpenFoodFacts(nutrients),
    source: "Brand"
  };
}

async function fetchUsdaFoods(query, apiKey) {
  const url = new URL(USDA_SEARCH_URL);
  url.searchParams.set("api_key", apiKey);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      query,
      dataType: DATA_TYPE_ORDER,
      pageSize: 50,
      pageNumber: 1
    }),
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) {
    throw new Error("USDA FoodData Central returned HTTP " + response.status + ".");
  }
  const result = await response.json();
  const foods = Array.isArray(result.foods) ? result.foods : [];
  return foods
    .map((food, index) => ({ food: normalizeUsdaFood(food), index, dataType: food && food.dataType }))
    .filter(result => result.food)
    .sort((left, right) =>
      DATA_TYPE_PRIORITY.get(left.dataType) - DATA_TYPE_PRIORITY.get(right.dataType) ||
      left.index - right.index
    )
    .map(result => result.food);
}

async function fetchOpenFoodFactsFoods(query, limit) {
  const params = new URLSearchParams({
    search_terms: query,
    search_simple: "1",
    action: "process",
    json: "1",
    lc: "en",
    page_size: "30",
    fields: "product_name,product_name_en,brands,lang,nutriments"
  });
  const response = await fetch(OPEN_FOOD_FACTS_SEARCH_URL + "?" + params.toString(), {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(4000)
  });
  if (!response.ok) {
    throw new Error("Open Food Facts returned HTTP " + response.status + ".");
  }
  const result = await response.json();
  const products = Array.isArray(result.products) ? result.products : [];
  return products.map(normalizeOpenFoodFactsFood).filter(Boolean).slice(0, limit);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Use a GET request for food search." });
  }

  const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (query.length < 2 || query.length > 100) {
    return res.status(400).json({ error: "Search terms must be between 2 and 100 characters." });
  }

  const apiKey = process.env.USDA_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Food search is not configured. Set USDA_API_KEY on the server." });
  }

  let usdaFoods = [];
  let usdaWarning = "";
  try {
    usdaFoods = await fetchUsdaFoods(query, apiKey);
  } catch (error) {
    usdaWarning = "USDA FoodData Central is unavailable; showing eligible brand results when available.";
    console.error("USDA FoodData Central search failed:", error.name || "Unknown error");
  }

  const remainingCount = Math.max(0, REQUIRED_RESULT_COUNT - usdaFoods.length);
  let brandFoods = [];
  let brandWarning = "";
  if (remainingCount > 0) {
    try {
      const existingNames = new Set(usdaFoods.map(food => food.name.toLocaleLowerCase()));
      const candidates = await fetchOpenFoodFactsFoods(query, 30);
      for (const food of candidates) {
        const key = food.name.toLocaleLowerCase();
        if (existingNames.has(key)) continue;
        existingNames.add(key);
        brandFoods.push(food);
        if (brandFoods.length === remainingCount) break;
      }
    } catch (error) {
      brandWarning = "Open Food Facts fallback is unavailable.";
      console.error("Open Food Facts fallback search failed:", error.name || "Unknown error");
    }
  }

  if (!usdaFoods.length && !brandFoods.length && (usdaWarning || brandWarning)) {
    return res.status(502).json({ error: [usdaWarning, brandWarning].filter(Boolean).join(" ") });
  }

  return res.status(200).json({
    foods: [...usdaFoods, ...brandFoods],
    warning: usdaWarning || brandWarning || ""
  });
};
