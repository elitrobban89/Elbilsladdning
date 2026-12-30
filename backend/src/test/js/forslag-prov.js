/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
/*
 * Prov för de tre laddförslagen (laddForslag i ev-app.js), med stationerna i Kungsbacka.
 * Kör:  node backend/src/test/js/forslag-prov.js
 * Funktionerna klipps ur den riktiga filen, så provet kör produktionskoden.
 */
const fs = require("fs"), path = require("path"), assert = require("assert");
const kalla = fs.readFileSync(path.join(__dirname, "..", "..", "main", "resources", "static", "ev-app.js"), "utf8").replace(/\r\n/g, "\n");
const klipp = (fran, till) => {
  const i = kalla.indexOf(fran), j = kalla.indexOf(till, i);
  if (i < 0 || j < 0) throw new Error("Hittar inte " + fran);
  return kalla.slice(i, j);
};
const pris = klipp("// ===== PRISLOGIK BÖRJAR", "// ===== PRISLOGIK SLUTAR");
const park = klipp("  const KANDA_PARKERINGAR", "  function parkeringTag(");
const kod = pris + "\n" + (pris.includes("KANDA_PARKERINGAR") ? "" : park) + klipp("  function evTid(", "\n  }\n") + "\n  }\n" + klipp("  function laddForslag(", "  /** Laddstationerna nära dig");
const app = new Function("state", "esc", "operatorUrl", kod + "\nreturn { evRekommendation, evPublikLaddare, state, laddForslag, forslagKort, parkeringFor };")(
  { natverkspriser: [{ natverk: "recharge", pris: "~6,49 kr/kWh", abonnemang: { namn: "Recharge Move", pris: "~4,49 kr/kWh", manad: 79 } }] }, x => x, () => null);

const st = (name, address, distanceKm, kw, kr, operator, connectorCount) => ({ name, address, distanceKm, stationKw: kw, maxEffKw: kw,
  connectorType: kw >= 50 ? "CCS Combo 2 (DC)" : "Type 2 (AC)", operator, connectorCount, chargepricePerKwh: "~" + kr + " kr/kWh" });
const kandidater = [
  st("Kungsbacka Storgatan - Qwello", "Storgatan, Kungsbacka", 0.3, 22, "4,95", "Qwello", 2),
  st("P-Hus Kungsgatan 6", "Kungsgatan 6, KUNGSBACKA", 0.3, 22, "5,00", "", 18),
  st("Kungsbacka Parkering Bissmarksgatan #1", "Bissmarksgatan , KUNGSBACKA", 0.3, 22, "4,95", "", 4),
  st("Kungsmässan", "Varlagård 2, Kungsbacka", 0.6, 22, "5,00", "ChargeNode", 21),
  st("Circle K Kungsbacka Onsala", "Oskarsberg", 1.7, 300, "6,69", "Circle K", 6),
  st("McDonalds Onsalamotet", "Kollavarvsvägen 18, KUNGSBACKA", 1.8, 225, "6,49", "Recharge (Formerly Fortum Charge & Drive)", 11),
  st("Mer Max Kungsbacka", "Göteborgsvägen 225, Kungsbacka", 2.6, 200, "5,10", "", 8)
];
let n = 0;
const prov = (namn, f) => { f(); n++; console.log("  ok  " + namn); };

for (const bat of [40, 60, 82]) prov("Kungsmässan först och McDonald's som snabbladdare, batteri " + bat + " kWh", () => {
  const f = app.laddForslag({ kandidater }, { batteryKwh: bat, maxAcKw: 11, maxDcKw: 170 });
  assert.deepStrictEqual(f.map(x => x.s.name), ["Kungsmässan", "McDonalds Onsalamotet", "Mer Max Kungsbacka"]);
});
prov("kortet säger att medlemskap krävs, och att Kungsmässan har 21 laddare", () => {
  const f = app.laddForslag({ kandidater }, { batteryKwh: 60, maxAcKw: 11, maxDcKw: 170 });
  assert.match(app.forslagKort(f[0]), /22 kW.*21 laddare · bilen laddar upp till 11 kW/s);
  assert.match(app.forslagKort(f[1]), /Recharge Move 4,49 kr\/kWh \(kräver medlemskap, 79 kr\/mån\)/);
  assert.match(app.forslagKort(f[1]), /11 laddare/);
});
prov("MG5 (87 kW) får Kungsmässan och McDonald's, utan ultrasnabbkort", () => {
  const f = app.laddForslag({ kandidater }, { batteryKwh: 61.1, maxAcKw: 11, maxDcKw: 87 });
  assert.deepStrictEqual(f.map(x => x.s.name), ["Kungsmässan", "McDonalds Onsalamotet"]);
  assert.match(app.forslagKort(f[1]), /bilen laddar upp till 87 kW/);
});
prov("laddsidans publika laddare är Kungsmässan, med och utan stationssökning", () => {
  const bil = { batteryKwh: 61.1, maxAcKw: 11, maxDcKw: 87 };
  assert.strictEqual(app.evPublikLaddare(bil), null);
  app.state.publikaLaddare = { nyckel: "x", laddare: kandidater };
  const p = app.evPublikLaddare(bil);
  assert.deepStrictEqual([p.namn, p.kw, p.kr, p.antal], ["Kungsmässan", 22, 5, 21]);
  app.state.lastData = { kandidater };
  assert.strictEqual(app.evPublikLaddare(bil).namn, "Kungsmässan");
});
prov("laddare utomlands: omräknat pris, inget svenskt medlemskap och inget förslag utan pris", () => {
  const no = (namn, usageCost) => Object.assign(st(namn, "", 1, 150, "0", "Recharge", 4), { chargepricePerKwh: null, usageCost, country: "NO" });
  const f = app.laddForslag({ kandidater: [no("Recharge Oslo", "~6,25 kr/kWh (5,90 norska kr)"), no("Utan pris", "")] }, { batteryKwh: 60, maxAcKw: 11, maxDcKw: 170 });
  assert.deepStrictEqual(f.map(x => [x.s.name, x.rad.kr]), [["Recharge Oslo", 6.25]]);
  assert.match(app.forslagKort(f[0]), /5,90 norska kr/);
  assert.strictEqual(app.laddForslag({ kandidater: [no("Sentrum P-hus", "~6,25 kr/kWh")] }, { batteryKwh: 60, maxAcKw: 11, maxDcKw: 170 })[0].rad.park, 0);
  assert.doesNotMatch(app.forslagKort(f[0]), /Recharge Move/);
});
prov("flest laddare vinner bara när priset är nästan lika", () => {
  const car = { batteryKwh: 60, maxAcKw: 11, maxDcKw: 170 };
  const val = kr => app.laddForslag({ kandidater: [st("Liten", "", 1, 22, "4,00", "", 2), st("Stor", "", 1, 22, kr, "", 20)] }, car)[0].s.name;
  assert.strictEqual(val("4,30"), "Stor");
  assert.strictEqual(val("5,00"), "Liten");
});
prov("rekommendationen: Kungsmässan utan parkeringsavgift, i andra hand Recharge Move vid McDonald's", () => {
  const bil = { name: "MG5 Long Range", batteryKwh: 61.1, maxAcKw: 11, maxDcKw: 87 };
  const t = app.evRekommendation({ kandidater }, bil);
  assert.match(t, /^Med en MG5 Long Range skulle du helst ladda på Kungsmässan \(0,6 km bort\): 5,00 kr\/kWh och 21 laddare\. Gratis parkering/);
  assert.match(t, /slipper parkeringsavgiften/);
  assert.match(t, /3 tim 20 min\. I andra hand.*Recharge Move vid McDonalds Onsalamotet.*4,49 kr\/kWh med medlemskap för 79 kr\/mån\.$/);
  assert.doesNotMatch(t, /NaN|undefined|null|din bil/);
  assert.strictEqual(app.evRekommendation({ stations: [] }, bil), null);
  assert.strictEqual(app.evRekommendation({ kandidater }, null), null);
  assert.doesNotMatch(app.evRekommendation({ kandidater }, { name: "X", batteryKwh: 0, maxAcKw: 0, maxDcKw: 0 }), /NaN|undefined|null/);
  console.log("      " + t);
});
prov("gatuparkeringen i Kungsbacka kostar, samma gatunamn i en annan stad är okänt", () => {
  assert.strictEqual(app.parkeringFor(kandidater[0]).avgift, true);
  assert.strictEqual(app.parkeringFor({ name: "Hamntorget", address: "Hamntorget, Varberg" }), null);
});
console.log(n + " prov gröna");
