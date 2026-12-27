/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
/*
 * Direktlänken från CarAdvice (?bil=...&kwh=...&km=...) väljer rätt bil och rätt version.
 *
 * Kör:  node backend/src/test/js/lank-prov.js
 */
const fs = require("fs"), path = require("path"), assert = require("assert");
const APP = fs.readFileSync(path.join(__dirname, "../../main/resources/static/ev-app.js"), "utf8");
const bit = APP.slice(APP.indexOf("// ===== BIL UR LÄNK BÖRJAR"), APP.indexOf("// ===== BIL UR LÄNK SLUTAR"));
const evBilUrLank = new Function(bit + "\nreturn evBilUrLank;")();

// Rader ur den riktiga listan i /api/cars
const CARS = [["Hyundai IONIQ 5", 77.4, 507], ["Hyundai IONIQ 6", 77.4, 614], ["Kia EV4 Fastback 58.3 kWh", 58.3, 440], ["Kia EV4 Fastback 81.4 kWh", 81.4, 633],
  ["MG4 Long Range", 64, 450], ["MG5 Long Range", 61.1, 400], ["MG5 Standard Range", 50.3, 320], ["MG ZS EV Long Range", 72.6, 440], ["MG ZS EV 44.5 kWh", 44.5, 263], ["MG MGS5 EV 49 kWh", 49, 340],
  ["Mercedes EQA 250", 66.5, 426], ["Renault Megane E-Tech", 60, 450], ["Škoda Enyaq iV 60", 62, 412], ["Škoda Enyaq iV 80", 82, 534], ["Tesla Model 3", 75, 513], ["Tesla Model 3 Standard Range Plus 55 kWh", 55.4, 430], ["Tesla Model Y", 75, 533],
  ["Volkswagen ID.3", 58, 426], ["Volkswagen ID.4", 77, 481], ["Volkswagen ID.Buzz", 77, 418], ["Volvo EX30 Single Motor", 51, 344]
].map(([name, batteryKwh, rangeKm]) => ({ name, batteryKwh, rangeKm }));
const PROV = [
  ["Tesla Model 3", 55.4, 430, "Tesla Model 3 Standard Range Plus 55 kWh"], ["Tesla Model 3 Long Range", 75, 513, "Tesla Model 3"], ["Tesla Model 3", null, null, "Tesla Model 3"],
  ["MG MG5 Electric", 50.3, 320, "MG5 Standard Range"], ["MG5", 61.1, 400, "MG5 Long Range"], ["MG MG4", 64, 450, "MG4 Long Range"], ["MG ZS EV", 44.5, 263, "MG ZS EV 44.5 kWh"],
  ["Volkswagen ID.4", 77, 481, "Volkswagen ID.4"], ["Volkswagen ID.3 Pro", 58, 426, "Volkswagen ID.3"], ["Volkswagen ID. Buzz", 77, 418, "Volkswagen ID.Buzz"], ["Hyundai Ioniq 5", 77.4, 507, "Hyundai IONIQ 5"],
  ["Mercedes-Benz EQA 250", 66.5, 426, "Mercedes EQA 250"], ["Skoda Enyaq iV 80", 82, 534, "Škoda Enyaq iV 80"], ["Renault Mégane E-Tech", 60, 450, "Renault Megane E-Tech"], ["Kia EV4 Fastback", 81.4, 633, "Kia EV4 Fastback 81.4 kWh"],
  ["Tesla Model S", 100, 600, null], ["Volvo XC60 T8", 18.8, 80, null], ["Volvo", null, null, null], [null, null, null, null]
];
let fel = 0;
for (const [namn, kwh, km, vill] of PROV) {
  const i = evBilUrLank(CARS, namn, kwh, km), fick = i < 0 ? null : CARS[i].name;
  try { assert.strictEqual(fick, vill); console.log("  ok    " + namn + " -> " + fick); } catch (e) { fel++; console.log("  FEL   " + namn + ": fick " + fick + ", ville ha " + vill); }
}
process.exit(fel ? 1 : 0);
