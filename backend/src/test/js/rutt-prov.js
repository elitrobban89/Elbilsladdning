/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
/*
 * Prov för frågan som ställs till chatboten när en rutt är planerad.
 *
 * Kör:  node backend/src/test/js/rutt-prov.js
 *
 * 2026-12-20 svarade boten om en MG ZS EV fast en Volvo C40 var vald: frågan sa inte vilken bil
 * rutten gällde, och gamla chattrader om andra bilar följde med.
 */
const fs = require("fs");
const path = require("path");

const kalla = fs.readFileSync(path.join(__dirname, "..", "..", "main", "resources", "static", "ev-app.js"), "utf8").replace(/\r\n/g, "\n");
function klipp(start) {
  const i = kalla.indexOf(start);
  if (i < 0) throw new Error("hittar inte " + start);
  return kalla.slice(i, kalla.indexOf("\n  }\n", i) + 5);
}
const bygg = new Function("state", "elprisKontext", "tolkaLaddpris",
  klipp("  function evRuttBehov(") + klipp("  function evRuttFraga(") + klipp("  function buildStationContext(")
  + "\n return { behov: evRuttBehov, fraga: evRuttFraga, kontext: buildStationContext };");

const c40 = { name: "Volvo C40 Single Motor", batteryKwh: 69, rangeKm: 480, maxDcKw: 180, maxAcKw: 11, priceKr: 500000 };
const mg = { name: "MG ZS EV Long Range", batteryKwh: 72.6, rangeKm: 440, maxDcKw: 92, maxAcKw: 11, priceKr: 400000 };
const stopp = { distanceFromStartKm: 258.5, station: { name: "Mjölby", maxEffKw: 136, connectorType: "CCS Combo 2 (DC)" } };
const rutt = { destination: "Stockholm", startDisplay: "Kungsbacka", distanceKm: 487.9, durationMin: 369, carName: c40.name, stops: [stopp], stopsNeeded: 1 };
const app = (lastData) => bygg({ cars: [mg, c40], carIndex: 1, lastRoute: rutt, lastData }, () => null, () => ({}));

let fel = 0;
function prov(namn, villkor) { console.log((villkor ? "  ok    " : "  FEL   ") + namn); if (!villkor) fel++; }

const a = app(null), behov = a.behov(rutt, [mg, c40]), fraga = a.fraga(rutt, behov);
prov("åtgången räknas på ruttens bil, till första stoppet", behov.km === 259 && behov.atgang === 63 && behov.start === 75);
prov("frågan med laddstopp säger vilken bil det är", fraga.includes("min Volvo C40 Single Motor") && fraga.includes("63 %") && fraga.includes("75 %"));
const utan = Object.assign({}, rutt, { stops: [], stopsNeeded: 0, distanceKm: 200 });
prov("frågan utan laddstopp säger också bilen", a.fraga(utan, a.behov(utan, [c40])).includes("min Volvo C40 Single Motor"));
prov("aldrig mer än 100 % vid start", a.behov(Object.assign({}, utan, { distanceKm: 400 }), [c40]).start === 100);
prov("okänd bil ger ingen påhittad procent", !/%|null|undefined|\?/.test(a.fraga(utan, a.behov(utan, []))));
prov("rutten följer med även utan laddstationer i närheten", /PLANERAD RUTT[\s\S]*Bil: Volvo C40 Single Motor[\s\S]*~63 %/.test(a.kontext()));
const skicka = klipp("  async function triggerRouteProactiveMessage(");
prov("gamla chattrader skickas inte med ruttfrågan", !/chatHistory\.slice/.test(skicka));

console.log(fel === 0 ? "\nAlla prov gröna" : "\n" + fel + " fel");
process.exit(fel ? 1 : 0);
