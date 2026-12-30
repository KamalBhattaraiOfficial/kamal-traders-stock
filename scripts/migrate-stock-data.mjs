const sourceUrl = "https://raw.githubusercontent.com/KamalBhattaraiOfficial/kamal-traders-stock/main/data/stock-data.json";
const appUrl = process.env.STOCK_APP_URL?.replace(/\/+$/, "");
const migrationKey = process.env.MIGRATION_KEY;

if (!appUrl || !migrationKey) {
  console.error("Set STOCK_APP_URL and MIGRATION_KEY in the current shell; do not put them in a file.");
  process.exit(1);
}

const sourceResponse = await fetch(sourceUrl, {cache:"no-store"});
if (!sourceResponse.ok) throw new Error(`Could not read the latest GitHub inventory (${sourceResponse.status}).`);
const data = await sourceResponse.json();
if (!Array.isArray(data.items) || data.items.length < 308 ||
    !Array.isArray(data.categories) || !Array.isArray(data.supplierRates)) {
  throw new Error("The GitHub source did not pass the expected 308-item inventory validation.");
}
const ids = data.items.map(item => item.id);
if (ids.some(id => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) {
  throw new Error("The GitHub inventory has missing or duplicate item IDs; migration stopped.");
}

const response = await fetch(`${appUrl}/api/migrate`, {
  method:"POST",
  headers:{"Content-Type":"application/json","X-Migration-Key":migrationKey},
  body:JSON.stringify({data})
});
let result = {};
try { result = await response.json() } catch {}
if (!response.ok) {
  throw new Error(result.error || `D1 migration failed (${response.status}); source data was not modified.`);
}
if (result.initialized !== true || result.items !== data.items.length ||
    result.categories !== data.categories.length) {
  throw new Error("D1 did not confirm the expected imported record counts.");
}
console.log(`Imported ${result.items} items, ${result.categories} categories, and ${data.supplierRates.length} supplier-rate lines. D1 revision ${result.revision}.`);
