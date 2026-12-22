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
const bygg = new Function("state", "elprisKontext", "tolkaLaddpris", "document", "abonnemangFor",
  klipp("  function evRuttBehov(") + klipp("  function evRuttFraga(") + klipp("  function buildStationContext(") + klipp("  function evChattFakta(") + klipp("  function evRackvidd(") + klipp("  function verkligaMil(") + klipp("  function evTid(")
  + kalla.match(/  const LADDKURVA = .*\n/)[0] + klipp("  function dcLaddtidMin(")
  + "\n return { behov: evRuttBehov, fraga: evRuttFraga, kontext: buildStationContext, fakta: evChattFakta };");

const c40 = { name: "Volvo C40 Single Motor", batteryKwh: 69, rangeKm: 480, maxDcKw: 180, maxAcKw: 11, priceKr: 500000 };
const mg = { name: "MG ZS EV Long Range", batteryKwh: 72.6, rangeKm: 440, maxDcKw: 92, maxAcKw: 11, priceKr: 400000 };
const stopp = { distanceFromStartKm: 258.5, station: { name: "Mjölby", maxEffKw: 136, connectorType: "CCS Combo 2 (DC)" } };
const rutt = { destination: "Stockholm", startDisplay: "Kungsbacka", distanceKm: 487.9, durationMin: 369, carName: c40.name, stops: [stopp], stopsNeeded: 1 };
const app = (lastData) => bygg({ cars: [mg, c40], carIndex: 1, lastRoute: rutt, lastData }, () => null, t => ({ krPerKwh: parseFloat(t) || null }), { getElementById: () => ({ value: "1200" }) }, s => s.name.includes("Recharge") ? { pris: "4.49" } : null);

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

// Färdiga svar till chatboten: samma siffror som vyerna, räknade för hand här.
const mg5 = { name: "MG5 Long Range", batteryKwh: 61.1, rangeKm: 400, maxDcKw: 87, maxAcKw: 11 };
const lad = [
  { name: "Kungsmässan", connectorType: "Typ 2 (AC)", stationKw: 22, distanceKm: 0.6, usageCost: "5.00" },
  { name: "Circle K", connectorType: "CCS (DC)", stationKw: 300, distanceKm: 1.2, usageCost: "6.99" },
  { name: "Recharge Move", connectorType: "CCS (DC)", stationKw: 150, distanceKm: 1.7, usageCost: "6.49" },
  { name: "Gammal", connectorType: "CCS (DC)", stationKw: 50, distanceKm: 0.2, usageCost: "3.00" }];
const f = a.fakta(mg5, lad, 1200).join("\n");
prov("vintern räknas på verklig räckvidd", f.includes("20 till 27 mil") && f.includes("fullt batteri: 34 mil"));
prov("laddningar om året och dagar emellan stämmer med varandra", /vald körsträcka 1.200 mil om året: ungefär var 6:e dag, cirka 59 laddningar om året/.test(f));
prov("20 till 80 % är 60 % av batteriet", f.includes("60 % av batteriet: 36,7 kWh"));
prov("snabbaste laddaren är en laddare, och billigast av dem som är lika snabba för bilen", /Snabbaste laddaren i närheten för bilen: Recharge Move, 1,7 km bort, 150 kW \(bilen tar emot högst 87 kW\), 20 till 80 % på 3\d min, 6,49 kr\/kWh, med medlemskap 4,49 kr\/kWh\. En annan/.test(f));
prov("utan vald bil vinner den starkaste laddaren", a.fakta(null, lad, 1200).join().includes("närheten: Circle K"));
prov("inga laddare och ingen bil ger inga rader", a.fakta(null, null, 0).length === 0);
prov("bil utan räckvidd ger inga påhittade tal", !/NaN|undefined|Infinity|null/.test(a.fakta({ name: "X", batteryKwh: 50 }, lad, 0).join()));
prov("en viss laddplats har sin egen kostnad och tid", f.includes("Kungsmässan, vanlig laddare 22 kW, 5,00 kr/kWh, 20 till 80 % kostar 183 kr och tar 3 tim 20 min"));
prov("raderna följer med i kontexten", a.kontext().includes("FÄRDIGA SVAR"));

console.log(fel === 0 ? "\nAlla prov gröna" : "\n" + fel + " fel");
process.exit(fel ? 1 : 0);
