/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
/*
 * Prov för prislogiken i ev-app.js.
 *
 * Kör:  node backend/src/test/js/pris-prov.js
 *
 * VARFÖR DEN FINNS. ev-app.js är 2 300 rader utan ett enda prov, och 2026-08-18 gick ett
 * "data is not defined" hela vägen till drift eftersom en utbrytning bara syntaxkollades.
 * En ReferenceError syns först när raden KÖRS — och den raden kördes bara när AI:n gett
 * ett svar, alltså aldrig i den vy jag råkade titta på.
 *
 * Prislogiken är det som borde provas först: den räknar fram kronor som visas för
 * användaren ("Full laddning ~X kr", "+Y kr jämfört med hemmaladdning", laddkalkylens
 * kostnad), och den låg förut inline på tre ställen med var sin kopia av växelkursen.
 *
 * HUR DEN LÄSER KODEN. Filen klipper ut blocket mellan markörerna PRISLOGIK BÖRJAR och
 * PRISLOGIK SLUTAR ur den riktiga ev-app.js och kör det. Ingen kopia av logiken finns
 * här — flyttas markörerna, eller byter någon namn på funktionerna, faller provet.
 */
const fs = require("fs");
const path = require("path");

const APP = path.join(__dirname, "..", "..", "main", "resources", "static", "ev-app.js");
const kalla = fs.readFileSync(APP, "utf8");

const START = "// ===== PRISLOGIK BÖRJAR";
const SLUT = "// ===== PRISLOGIK SLUTAR =====";
const i = kalla.indexOf(START);
const j = kalla.indexOf(SLUT);
if (i < 0 || j < 0) {
  console.error("Hittade inte prislogikens markörer i ev-app.js — har de flyttats eller döpts om?");
  process.exit(1);
}

// Kör blocket och plocka ut funktionerna. eval i ett prov är rätt verktyg här: poängen
// är att köra PRODUKTIONSKODEN, inte en avskrift av den.
const block = kalla.slice(i, j + SLUT.length);
const hamta = new Function(block + `
  return { EUR_SEK, HEMMA_KR_PER_KWH, tolkaLaddpris, fullLaddningKr, verkligaMil, krPerMilAv, merKostnadMotHemma,
           ENERGISKATT_KR, ELNAT_RORLIG_KR, hemmaprisKr, elzonFranPosition, dcLaddtidMin };
`);
const P = hamta();

let fel = 0;
function prov(namn, fn) {
  try { fn(); console.log("  ok    " + namn); }
  catch (e) { fel++; console.log("  FEL   " + namn + "\n          " + e.message); }
}
function lika(fick, vantat, vad) {
  const a = JSON.stringify(fick), b = JSON.stringify(vantat);
  if (a !== b) throw new Error((vad || "") + " fick " + a + ", väntade " + b);
}

console.log("\nPrislogik ur ev-app.js\n");

// ---- tolkaLaddpris ----
prov("svenskt pris med komma", () => lika(P.tolkaLaddpris("4,75 kr/kWh"), { krPerKwh: 4.75, gratis: false, varEur: false }));
prov("svenskt pris med punkt", () => lika(P.tolkaLaddpris("4.75 kr/kWh"), { krPerKwh: 4.75, gratis: false, varEur: false }));
prov("heltal utan decimal", () => lika(P.tolkaLaddpris("5 kr/kWh"), { krPerKwh: 5, gratis: false, varEur: false }));

prov("varEur flaggas sa stationskortet kan visa omraknat pris", () => {
  // Stationskortet visar rakraften i kronor NAR kallan angett euro, annars ratexten.
  // Foll 2026-08-18: refaktoreringen tog bort isEur men lamnade kvar anvandningen.
  if (P.tolkaLaddpris("0,45 EUR/kWh").varEur !== true) throw new Error("EUR-pris flaggades inte");
  if (P.tolkaLaddpris("4,75 kr/kWh").varEur !== false) throw new Error("svenskt pris flaggades som EUR");
  if (P.tolkaLaddpris("").varEur !== false) throw new Error("tom strang flaggades som EUR");
});

prov("EUR räknas om med EUR_SEK, inte med ett hårdkodat tal", () => {
  const r = P.tolkaLaddpris("0,45 EUR/kWh");
  lika(r.krPerKwh, 0.45 * P.EUR_SEK, "omräkningen");
  if (P.EUR_SEK !== 11.23) throw new Error("kursen har ändrats — uppdatera provet medvetet");
});

prov("dagens eurokurs från servern ersätter reserven", () => {
  if (!/let EUR_SEK = /.test(kalla) || !/d\.eurSek > 0\) EUR_SEK = d\.eurSek/.test(kalla)) throw new Error("kursen kopplas inte in");
});

prov("gratis flaggas, oavsett skiftläge och språk", () => {
  if (!P.tolkaLaddpris("Gratis").gratis) throw new Error("svenska 'Gratis' missades");
  if (!P.tolkaLaddpris("FREE parking").gratis) throw new Error("engelska 'FREE' missades");
});

prov("tomt eller okänt pris ger null, inte 0", () => {
  lika(P.tolkaLaddpris("").krPerKwh, null, "tom sträng");
  lika(P.tolkaLaddpris("okänt pris").krPerKwh, null, "text utan tal");
  lika(P.tolkaLaddpris(null).krPerKwh, null, "null");
  lika(P.tolkaLaddpris(undefined).krPerKwh, null, "undefined");
});

prov("plockar FÖRSTA talet, inte ett hopklistrat", () => {
  // "1,50-3,50 kr/kWh" ska ge 1,50 - den gamla regexen /[\d,.]+/ svalde bindestrecket
  // aldrig men matchade "1,50" korrekt; provet låser att beteendet inte glider.
  lika(P.tolkaLaddpris("1,50-3,50 kr/kWh").krPerKwh, 1.5);
});

// ---- fullLaddningKr ----
prov("full laddning avrundas till hel krona", () => lika(P.fullLaddningKr(64, 4.75, false), 304));
prov("gratis station ger null, inte 0 kr", () => lika(P.fullLaddningKr(64, 4.75, true), null));
prov("saknat batteri eller pris ger null", () => {
  lika(P.fullLaddningKr(null, 4.75, false), null, "utan batteri");
  lika(P.fullLaddningKr(64, null, false), null, "utan pris");
});

// ---- verkligaMil ----
prov("verklig räckvidd är WLTP minus 15 %, i mil", () => lika(P.verkligaMil(475), 40));
prov("saknad räckvidd ger null", () => lika(P.verkligaMil(null), null));

// ---- krPerMilAv ----
prov("kr/mil räknas ur full laddning och verkliga mil", () => lika(P.krPerMilAv(304, 40), 8));
prov("kr/mil ger null när underlaget saknas", () => {
  lika(P.krPerMilAv(null, 40), null, "utan kostnad");
  lika(P.krPerMilAv(304, null), null, "utan mil");
  lika(P.krPerMilAv(304, 0), null, "noll mil får aldrig ge division med noll");
});

// ---- merKostnadMotHemma ----
prov("merkostnad mot hemmaladdning", () => {
  // 64 kWh hemma = 64 * 2,00 = 128 kr. Station 304 kr => 176 kr dyrare.
  lika(P.merKostnadMotHemma(64, 304), 176);
});
prov("billigare än hemma ger null, aldrig ett negativt tal", () => {
  lika(P.merKostnadMotHemma(64, 100), null);
});
prov("hemmapriset kommer från konstanten", () => {
  if (P.HEMMA_KR_PER_KWH !== 2.0) throw new Error("hemmapriset har ändrats — uppdatera provet medvetet");
});

// ---- gränsen mot noll ----
prov("noll kr/kWh behandlas som okänt, inte som gratis-0", () => {
  // Ett pris på 0 i datat är nästan alltid saknad uppgift, inte en gratis laddare.
  // Gratis ska komma från ORDET gratis/free, och det provas för sig ovan.
  lika(P.fullLaddningKr(64, 0, false), null);
});

// ---- elprisremsan: hemmapris och elzon (2026-12-13) ----
prov("hemmapriset = (spot + skatt + rörlig nätavgift) × 1,25", () => {
  // 2,02 kr spot i SE3 en decemberkväll: (2,02 + 0,36 + 0,28) × 1,25 = 3,325 → 3,33
  lika(P.hemmaprisKr(2.02), 3.33);
});
prov("hemmapriset tar rutinens skatt och nätavgift när de finns", () => {
  lika(P.hemmaprisKr(1.0, 0.40, 0.20), 2.0);
});
prov("hemmapriset utan spotpris är okänt, inte 0", () => {
  lika(P.hemmaprisKr(null), null);
  lika(P.hemmaprisKr(NaN), null);
});
prov("reservkonstanterna är 2026 års nivå", () => {
  if (P.ENERGISKATT_KR !== 0.36) throw new Error("energiskatten har ändrats — uppdatera provet medvetet");
  if (P.ELNAT_RORLIG_KR !== 0.28) throw new Error("nätavgiften har ändrats — uppdatera provet medvetet");
});
const ZONER = [
  ["Kungsbacka", 57.49, 12.08, "SE3"], ["Göteborg", 57.71, 11.97, "SE3"], ["Stockholm", 59.33, 18.07, "SE3"],
  ["Varberg", 57.11, 12.25, "SE3"], ["Jönköping", 57.78, 14.16, "SE3"], ["Visby", 57.64, 18.30, "SE3"],
  ["Gävle", 60.67, 17.14, "SE3"],
  ["Malmö", 55.60, 13.00, "SE4"], ["Halmstad", 56.67, 12.86, "SE4"], ["Falkenberg", 56.90, 12.49, "SE4"],
  ["Växjö", 56.88, 14.81, "SE4"], ["Kalmar", 56.66, 16.36, "SE4"],
  ["Sundsvall", 62.39, 17.31, "SE2"], ["Östersund", 63.18, 14.64, "SE2"], ["Umeå", 63.83, 20.26, "SE2"],
  ["Skellefteå", 64.75, 20.95, "SE2"], ["Sorsele", 65.53, 17.53, "SE2"],
  ["Luleå", 65.58, 22.15, "SE1"], ["Piteå", 65.32, 21.48, "SE1"], ["Arjeplog", 66.05, 17.89, "SE1"], ["Kiruna", 67.86, 20.23, "SE1"]
];
for (const [stad, lat, lon, zon] of ZONER)
  prov("elzon " + stad + " = " + zon, () => lika(P.elzonFranPosition(lat, lon), zon));
prov("utan position finns ingen zon att gissa", () => lika(P.elzonFranPosition(null, null), null));

// ---- dcLaddtidMin: laddkurvan (2026-12-13) ----
// MG ZS EV Long Range, 72,6 kWh och 92 kW. Förut gav 10→100 % 47 min, som om bilen laddade
// fullt ända upp; chatten sa då att 47 min gällde 10–80 %.
prov("10–80 % för MG ZS EV Long Range tar ~44 min", () => {
  const t = P.dcLaddtidMin(72.6, 10, 80, 92);
  lika(t.min, 44); lika(t.over80Min, 0); lika(t.tillAttiMin, null);
});
prov("10–100 % tar nästan dubbelt så lång tid, och sista 20 procenten syns", () => {
  const t = P.dcLaddtidMin(72.6, 10, 100, 92);
  lika(t.min, 81); lika(t.over80Min, 37); lika(t.tillAttiMin, 44);
});
prov("80–100 % tar lika lång tid som 10–80 % ungefär, inte en tredjedel", () => {
  const sista = P.dcLaddtidMin(72.6, 80, 100, 92).min, forsta = P.dcLaddtidMin(72.6, 10, 80, 92).min;
  if (sista < forsta * 0.7) throw new Error("80–100 % " + sista + " min mot 10–80 % " + forsta + " min");
});
prov("en 50 kW-station är ett tak, inte en ny kurva", () => {
  // Bilen klarar 92 kW: 10–80 % går i stationens fulla 50 kW, kurvan biter först över 80 %.
  const t = P.dcLaddtidMin(72.6, 10, 100, 92, 50);
  lika(t.tillAttiMin, 61); lika(t.over80Min, 37); lika(t.min, 98);
});
prov("en station starkare än bilen ändrar ingenting", () => {
  lika(P.dcLaddtidMin(72.6, 10, 80, 92, 300).min, P.dcLaddtidMin(72.6, 10, 80, 92).min);
});
prov("laddtid utan batteri, effekt eller intervall är okänd", () => {
  lika(P.dcLaddtidMin(0, 10, 80, 92), null);
  lika(P.dcLaddtidMin(72.6, 10, 80, 0), null);
  lika(P.dcLaddtidMin(72.6, 80, 80, 92), null);
});

console.log(fel === 0 ? "\nAlla prov gröna\n" : "\n" + fel + " prov föll\n");
process.exit(fel === 0 ? 0 : 1);
