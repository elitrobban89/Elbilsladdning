// Prov av fliken Bästa elbilarna ur ev-app.js. Kör: node basta-prov.js
const fs = require("fs"), path = require("path");
const kalla = fs.readFileSync(path.join(__dirname, "../../main/resources/static/ev-app.js"), "utf8").replace(/\r\n/g, "\n");
const klipp = start => { const i = kalla.indexOf(start); if (i < 0) throw new Error("saknas: " + start); return kalla.slice(i, kalla.indexOf("\n  }\n", i) + 5); };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const bygg = state => new Function("state", "esc", ["evNar", "evVagg", "evKortskal", "buildBastaHtml"].map(n => klipp("  function " + n + "(")).join("\n")
  + "\nreturn buildBastaHtml();")(state, esc);

let fel = 0;
const prov = (namn, f) => { try { f(); console.log("  ok    " + namn); } catch (e) { fel++; console.log("  FEL   " + namn + "\n          " + e.message); } };
const krav = (ok, text) => { if (!ok) throw new Error(text); };
const rad = (bil, o) => ({ lista: "basta", klass: "Kompakt", bil, visa: bil, kalla: "M3", lank: "https://m3.se/a", testad: "2026-09", betyg: 4.5, text: "Ett omdöme.", ...o });
const CARS = [{ name: "Annan" }, { name: "Dyr", rangeKm: 700, maxDcKw: 300, priceKr: 900000 }, { name: "Billig", rangeKm: 400, maxDcKw: 80, priceKr: 300000 }];
const kort = h => h.split('class="ev-vid ev-tips').slice(1);

prov("utan lista finns ingen flik", () => krav(bygg({ cars: CARS }) === "" && bygg({ cars: CARS, basta: { bilar: [] } }) === "", "ritades ändå"));
prov("siffrorna och märkena räknas ur bildatabasen", () => {
  const [dyr, billig] = kort(bygg({ cars: CARS, basta: { bilar: [rad("Dyr"), rad("Billig")] } }));
  krav(dyr.includes("700 km") && dyr.includes("Längst räckvidd") && dyr.includes("Snabbast laddning") && !dyr.includes("Lägst pris"), "fel märken på den dyra");
  krav(billig.includes("Lägst pris") && billig.includes("Mest räckvidd per krona") && billig.includes("ca 300"), "fel märken på den billiga");
  krav(billig.includes('data-valj-bil="2"') && billig.includes("★ 4,5") && billig.includes("M3 · sep. 2026"), "val, betyg eller källa saknas");
});
prov("testets eget pris går före bildatabasens", () => krav(/från 279.900 kr/.test(bygg({ cars: CARS, basta: { bilar: [rad("Billig", { prisKr: 279900 })] } })), "priset saknas"));
prov("en bil som saknas i databasen visas utan siffror och utan val", () => {
  const [k] = kort(bygg({ basta: { bilar: [rad("Okänd", { betyg: undefined, lank: undefined, testad: undefined })] } }));
  krav(!/ev-bb-rad|data-valj-bil|ev-bb-betyg|undefined|NaN|Läs testet/.test(k), "något ritades som inte finns");
});
prov("text ur filen kan inte bli HTML", () => krav(!bygg({ cars: CARS, basta: { bilar: [rad("Dyr", { visa: "<img src=x>", text: "<b>x" })] } }).includes("<img src=x"), "inte escapad"));

console.log(fel ? "\n" + fel + " prov FALLERADE" : "\nAlla prov gröna");
process.exit(fel ? 1 : 0);
