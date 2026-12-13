# EVLadd & Köpråd för elbilar ⚡

[![Build & Test](https://github.com/elitrobban89/Elbilsladdning/actions/workflows/maven.yml/badge.svg)](https://github.com/elitrobban89/Elbilsladdning/actions/workflows/maven.yml)

En webbaserad assistent för elbilar i Sverige: hitta kompatibla laddstationer nära dig, sorterade efter hastighet eller pris, och få AI-drivna köpråd när du ska välja din nästa elbil.

Live: [elitrobban.se/elbilsladdning](https://elitrobban.se/elbilsladdning/)

> **Åtkomst kräver prenumeration** — tjänsten är bakom en betalvägg (`ev-charging.js` från CarAdvice-backenden). En prenumeration på **49 kr/mån** via [elitrobban.se/bilradgivning](https://elitrobban.se/bilradgivning/) ger tillgång till båda tjänsterna med samma konto.

---

## Funktioner

- **GPS-baserad sökning** — hittar laddstationer inom 15 km automatiskt
- **73 bilmodeller** — Volvo, Tesla, BMW, Audi, Kia, Hyundai, MG, BYD m.fl. — filtrerar på kontakttyp och laddeffekt
- **Top 5 stationer** — visar de 5 bästa kompatibla stationerna inom 15 km; sortera på DC-effekt eller pris per kWh
- **Filtrera laddtyp** — visa endast snabbladdare DC (≥50 kW) med ett klick
- **Operatörsfilter** — klickbara chips ovanför stationslistan med unika operatörsnamn (Recharge, IONITY, Easypark osv.); filtret återställs automatiskt vid ny sökning
- **Räckvidd** — WLTP-räckvidd och uppskattad verklig räckvidd (~85 % av WLTP)
- **Laddtidsestimering** — ungefärlig tid för 20→80 % per DC-station baserat på din bil och stationens kW
- **Kostnadskalkyl** — kostnad för full laddning och kr/mil vid varje station
- **Hemjämförelse** — hur mycket dyrare det är att ladda på stationen vs hemma (~2 kr/kWh)
- **Laddningsfrekvens** — ange årskörsträcka och se hur ofta du behöver ladda
- **Favoritstationer** — spara och hantera favoritstationer, lagras i PostgreSQL per webbläsare (anonymt UUID)
- **Vroom: månadens siffror** — egen flik i karusellavdelningen med **månadens tio mest registrerade elbilar** (`GET /api/vroom-top-cars`) och månadens nyheter ur Vrooms pressrum (`GET /api/vroom-news`). Uppdateras av sig själv: båda källorna är RSS och cachen är sex timmar, så en ny månad syns utan att någon rör koden. Ingen schemalagd synk — tjänsten ligger på gratisnivån och sover, så ett cron-uttryck hade inte garanterat något. Svarar ingen källa ritas ingen flik alls
- **AI-rekommendation** — Groq LLM (`openai/gpt-oss-20b`, `reasoning_effort: low` så reasoning inte äter tokenbudgeten) ger ett konkret råd per sökning, märkt med ⚡ GROQ-badge; 30 min cache per bil+stationskombination sparar tokens och ger snabbare svar
- **Groq 429-fallback** — vid dagsgräns returneras regelbaserat svar (bästa stationen med km/kW) direkt utan AI-anrop; `quotaExceededUntil`-backoff nollställs automatiskt vid nästa lyckade anrop; chat-endpointen kontrollerar samma backoff-flagga
- **Rekommendations-cache** — 30 min TTL per bil+stationskombination; rensas automatiskt vid >200 entries för att hålla minnesanvändningen i schack
- **Fyndlistan: elbilar som tappat mest i värde** (2026-08-18) — `EvValueRetentionSyncService` räknar varje måndag 04:15 ut hur mycket tio vanliga elbilar har kvar av sitt nypris. **Två källor i samma tal:** nypriset för årsmodell 2021 är seedat i kod från [Kvdbils och Bilprisers artikel](https://www.kvd.se/artiklar/elbilar/sa-haller-10-vanliga-elbilar-sitt-varde) (2024-01-22) — ett nypris för en gammal årsmodell är ett historiskt faktum som inte åldras — medan medianpriset räknas på Blocket vid varje körning. **Därför blir siffran färskare än källan:** artikelns egen "pris idag"-kolumn är från januari 2024, och mätt 08-18 hade ID.4 gått från dess 82 % kvar till 55 %. **`fuel`-filtret är inte valfritt:** sökningen "Volvo XC40 Recharge" gav 43 annonser för 2021 och de flesta var **laddhybrider** (`Recharge T4/T5`) — Volvo kallar både PHEV och elbil för Recharge, så utan filtret hade en elbilslista räknat medianen på laddhybridpriser. Med filtret återstod fyra rena elbilar, under `MIN_ANNONSER`, och modellen hoppas då över i stället. **Trimordet matchas mot `model_specification`**, inte rubriken: `heading` är bara "Nissan Leaf" medan versionen står i specen ("62 kWh N-Connecta"), och ett filter mot rubriken gav noll träffar för fem av sex modeller. Publikt `GET /api/value-retention` (källorna följer med i svaret), admin `POST /api/admin/sync-value-retention`. Visas som **fyndtabell först i tabellkarusellen** och som **faktarad i "Visste du att"** — båda med Kvdbil och Blocket utskrivna
- **Prislogiken är utbruten och provad** (2026-08-18) — `tolkaLaddpris`, `fullLaddningKr`, `verkligaMil`, `krPerMilAv` och `merKostnadMotHemma` ligger mellan markörerna `PRISLOGIK BÖRJAR/SLUTAR` i `ev-app.js`. Låg förut inline på **tre** ställen (stationskorten, chattens stationskontext, laddkalkylen) med var sin kopia av växelkursen; nu finns `EUR_SEK` och `HEMMA_KR_PER_KWH` på var sin rad. **19 prov** körs med `node backend/src/test/js/pris-prov.js`, och **6 prov** för "Visste du att"-kortet med `node backend/src/test/js/funfact-prov.js` (bl.a. att AI-faktat kommer med i sökresultatet — grenen som brast — och att fyndraden uteblir när värdetappslistan är tom) — provfilen klipper ut blocket ur den riktiga ev-app.js och kör det, så ingen kopia av logiken finns i provet. Bakgrund: frontenden är 2 300 rader utan prov, och ett `data is not defined` gick till drift samma dag eftersom en utbrytning bara syntaxkollades — en ReferenceError syns först när raden körs
- **Din bil syns i "Jämför bilarna"** (2026-12-13) — den valda bilens rad i varje jämförelsetabell (räckvidd per 100 000 kr, WLTP mot verklig, snabbast DC-laddning, …) är ljust bärnstensfärgad med mörk text och en "Din bil"-etikett, och tabellen scrollar själv så att raden står mitt i rutan — både när fliken öppnas och när karusellen byter blad (`evScrollaTillValdBil`). Förut var raden halvgenomskinligt blå, vilket ovanpå kortets mörka botten blev mörkblått med mörk text, och den syntes bara efter ett bladbyte. Finns bilen inte i en lista står det under tabellen
- **Elprisremsan under laddtidskalkylatorn** (2026-12-13) — tre rutor sida vid sida: **spotpriset just nu** i användarens elzon (från Bilresas `/api/electricity-price`, alltså elprisetjustnu.se), ett **ungefärligt hemmapris** (spot + energiskatt + rörlig nätavgift, plus moms) med vad samma laddning kostar hemma och billigaste kommande kvarten, och **närmaste publika snabbladdare** med pris. Zonen uppskattas ur GPS-positionen med `elzonFranPosition` (grov karta, 21 orter provade) och går att byta för hand. Ett eget elpris ur elräkningen går att skriva in och sparas i webbläsaren. Energiskatten och nätavgiften hämtas från CarAdvices `/api/elkostnad`, som nattrutinen kontrollerar varje måndag; `ENERGISKATT_KR` och `ELNAT_RORLIG_KR` i prislogiken är reserven. **Alla priser visas inkl. moms**, även spotpriset. Saknar kalkylatorn station (OpenChargeMap svarar ibland tomt, och då stod kartan kvar med förra sökningens markörer medan remsan sa "Ingen snabbladdare hittad") hämtas närmaste laddare ur `/api/charging-price` som reserv, och ett tomt svar tömmer nu kartan. Uträkningen ligger i `elprisLaget()`, och `elprisKontext()` ger chatten samma siffror ("ELPRIS JUST NU"), så den kan svara på frågor om elpris, elzon och när det är billigast att ladda. Ruta 1 visar elpriset **allt inräknat** (spot + skatt + nät, med uppdelning) och ruta 2 billigaste tiden att ladda hemma. Den publika rutan har fyra steg: kalkylatorns snabbladdare, närmaste laddare med pris i sökresultatet (även AC), reserven ur `/api/charging-price` (ett fel eller 429 provas igen efter en minut i stället för att läsas som "ingen laddare"), och sist den senast kända laddaren inom 3 km, sparad i webbläsaren i högst 7 dygn. Provas i `pris-prov.js` och `elpris-prov.js` (31 prov)
- **Modellraden i märkesväljaren bär verklig räckvidd** (2026-08-29) — raden sa förut bara `58 kWh · AC 11 kW · DC 150 kW`, alltså tre laddsiffror och ingenting om hur långt bilen faktiskt går. Nu står **milen först och batteriet efter** (`~56 mil verklig · 79 kWh`) med laddeffekten ett steg svagare på egen rad, och en förklaring står **en gång** ovanför listan i stället för på varje rad: räckvidden är verklig, WLTP minus 15 %, samma `verkligaMil()` som "Din elbil" och laddkalkylen använder — inte en fjärde kopia av 0,85. **Täckningen är mätt innan raden byggdes:** alla **520** bilar i `/api/cars` har både `rangeKm` och `batteryKwh`, så inget kort behöver stå tomt; saknas talet ändå skrivs "räckvidd saknas" ut i stället för att raden tyst blir kortare, eftersom en rad som bara tappar milen ser identisk ut med en bil vi inte har. **Tre bilar har `maxDcKw = 0`** (Zoe 22 kWh, Zoe ZE40, Renault 5 40 kWh 95 hk) och fick förut "DC 0 kW", vilket läser som en mätning som gått fel — de säger nu "ingen snabbladdning", en sak man vill veta innan man väljer bilen. Rullgardinen bakom väljaren fick samma tal, så de två aldrig kan säga olika saker
- **Splashen håller kvar tills datan finns** (2026-08-20) — `ev-app.js` och `ev-splash.js` **serveras av CarAdvice**, inte härifrån: Elbilsladdning ligger på Renders gratisnivå och somnar efter ~15 min, och renderingsblockerande taggar från en sovande värd gav en sida där bara rubriken syntes. Filerna finns därför i **två repon och måste vara identiska** — ett driftprov jämför kopiorna här med dem som faktiskt serveras. Tre delar: **`ASSETS` är skilt från `API`** — datan bor här, filerna hos CarAdvice, och basen härleds ur `document.currentScript` så samma fil fungerar från båda värdarna; **kallstartsvakt** — en probe mot `/api/health` med tidsgräns 900 ms sätter `EV_COLD_START` och visar splashen även för en återkommande besökare (en tom sida läser som ett fel, en splash läser som att något händer), och anropet väcker dessutom tjänsten tidigare än första datahämtningen hade gjort; **splashen släpper på datan, inte på animationen** — `evDataKlar()` sätter `EV_DATA_READY` och skickar `ev-data-ready` **både vid träff och vid miss** (ett misslyckat anrop är också ett slut på väntan), och `narDataFinns()` väntar in signalen. Bakgrund: animationen tar ~5,5 s men billistan kom först vid 8,5 s under en uppmätt kallstart — 1,7 s där appen stod tom efter att splashen släppt, alltså precis det tomrum den fanns till för. **Taket är två tal, för hur länge det är rimligt att vänta beror på varför vi väntar:** svarade tjänsten snabbt på proben och datan ändå dröjer är något sönder längre bak, och då räcker **9 s**; är `EV_COLD_START` satt vaknar tjänsten och väntan har ett känt slut, och då gäller **20 s** — medvetet kortare än uppvakningen, inte en gissning om den. Uppvakningen är uppmätt till **121,2 s** (webbläsare, till billistan fanns) och **114,99 s** (`curl` mot `/api/health`) den 2026-08-20, båda mot en bevisat nedspunnen tjänst; talen 13,3 s och 73 s samma dag är alltså utstickare. **Inget tak kan täcka två minuter utan att låsa besökaren bakom en splash i över en minut** — och ett tak på 75 s brann av före datan varje gång ändå, så den långa väntan gav ingenting. Splashen täcker därför animationen plus en kort respit och släpper sedan fram en **läsbar** sida. Därför bär gränssnittet den väntan som blir kvar — **`bilVantetext()` i `ev-app.js` sätter rullgardinen till "Tjänsten startar — bilarna dyker upp strax…"** om `/api/cars` inte svarat inom 1 200 ms, och återställer originaltexten när bilarna kommer. Utan den stod sidan färdigladdad med "Välj bilmodell…" och noll bilar i **70 sekunder** efter att splashen gett upp — samma fel som splashen byggdes mot, ett lager längre ned. Funktionen returnerar sin egen återställare i stället för att någon annan ska minnas originaltexten. **Väntan SYNS numera också** (2026-08-30): klassen `ev-picker-vantar` på märkesväljarens rot tänder en roterande ring runt blixtplattan, ett ljussvep över avtryckaren och ett skimmer genom texten. Skälet är att texten ensam inte räckte — en knapp som byter ord men i övrigt ser exakt likadan ut läser fortfarande som en sida som står still, och det är just "står still" beskedet ska motbevisa. Tre detaljer är medvetna: svepet ligger i `background-image` och inte i ett absolut `::after`, eftersom ett positionerat pseudoelement målas **ovanpå** texten och tvättar ur den; skimret står bakom en `@supports`-vakt för `background-clip:text`, annars blir `color:transparent` en osynlig text där stödet fattas; och `prefers-reduced-motion` stoppar rörelsen men behåller ringen och den tända ramen, för rörelsen är en förklaring och inte en dekoration. Klassen sitter på **roten** och inte på avtryckaren, som `valj()` skriver över, och släcks av en gemensam `slutaVanta()` i både `fyll()` och `fel()` — ett felmeddelande som fortsätter snurra säger två motsatta saker samtidigt. Under kallstart står det dessutom **"tjänsten vaknar — det kan ta en stund…"** i stället för "väntar på datan…", eftersom vi vet varför det dröjer. **Stapeln fylls till 92 % av animationen och till 100 % först av `finish()`** — de sista åtta procenten *är* datan, och förut stod den på "100 % laddat" under hela väntan, alltså läste kortet som klart medan det enda som saknades var just det man väntade på. Skip-knappen går medvetet förbi väntan så att besökaren alltid kan ta sig ur. **45 prov** körs med `node backend/src/test/js/kallstart-prov.js`; provet klipper ut de riktiga blocken ur `ev-app.js` och `ev-splash.js` och kör dem, så ingen kopia av logiken finns i provet. Tre av dem (2026-10-06) läser repots WP-block och fäller det om någon tagg hämtar från den sovande tjänsten — se OBS-rutan under filstrukturen
- **IP-begränsning på stationssök** — max **30** förfrågningar per timme och IP (sliding window; höjt från 10 den 2026-12-13, eftersom varje bilbyte, sortering och omladdning är en sökning och 10 tog slut för en vanlig användare), 429 med svensk feltext vid överskridning — gränssnittet visar texten ("För många förfrågningar …") i stället för "HTTP 429"; IP-poster rensas i schemalagd task varje timme
- **Parallell exekvering** — OCM och NOBIL körs samtidigt; prisberikning för alla 5 stationer körs parallellt via virtuella trådar (`newVirtualThreadPerTaskExecutor`); sparar ~1–2 s per sökning vid cold cache
- **Stationslistan är hopfälld** bakom en glödande knapp ("⚡ Visa N kompatibla stationer inom 15 km") som ligger **först i `#ev-output`, alltså direkt under kartan** — `#ev-map` sitter omedelbart ovanför i `elbilsladdning-web.html`, och kartan visar samma stationer som listan. Glödet pulsar bara i hopfällt läge — en knapp som fortsätter blinka när den gjort sitt är bara störande — och stängs av vid `prefers-reduced-motion`. **Öppet läge lever i `state.stationsOpen`, inte i DOM:en:** operatörschippen och sorteringen renderar om hela utdatan, så utan det hade listan fällts ihop mitt under att man filtrerade i den. Kartan ligger i WP-skalet utanför `#ev-output` och påverkas inte av hopfällningen
- **Tipsen visas innan man valt bil** — `renderTipsOnly()` ritar karusellområdet med enbart de statiska fakta direkt vid sidladdning, och en gång till när försäljningstoppen hunnit hem så den dynamiska raden kommer med. Den avstår om `state.lastData` finns (en färdig sökning är rikare) eller om spinnern syns. `buildFunfactHtml(funFact)` och `carouselArea(body)` är egna funktioner just för att båda vägarna in ska ge samma kort och samma rubrik
- **"Visste du att"-karusell** — roterande kortlek med AI-genererat bilfakta, en automatiskt uppdaterad topplista-fakta (se nedan) + 23 statiska fakta (fyra som inte åldras — IONITY 350 kW i Norden, Vattenfall InCharge 33 000+ punkter, vinterpåverkan 20–40 %, Tesla Supercharger öppet sedan 2023 — plus 19 laddtips ur CarAdvice-insikterna, se nedan); **Carlas Elbilsindex är automatiskt sedan 2026-09-27** — carla.se står fortfarande bakom Vercels bot-vägg (HTTP 429 på varje sida), men samma siffror publiceras som pressmeddelande, och `CarlaIndexService` läser Carlas RSS-flöde hos Cision (samma lösning som Vroom via Mynewsdesk). `GET /api/carla-index` ger månad, antal sålda begagnade elbilar, medianpris och Carlas rubrik; bolagsnyheterna i samma flöde hoppas över. De två handskrivna maj-raderna ur Carla är borttagna. **Laddpriserna per nätverk uppdateras automatiskt** — `OperatorPriceService` hämtar CarAdvice `GET /api/laddpriser` (belagda av nattrutinen mot nätverkens egna prissidor) var sjätte timme och lägger dem över tabellen i koden, som numera är reserv; priser utanför 1–15 kr/kWh och hopp på mer än 60 % avvisas. **De tidsbundna faktaraderna** (säljtoppar, prognos, Årets Bil, marknadsandelar) bor i CarAdvice `laddtips.json` med datum och faller bort efter 180 dagar. **Värdetappsraden roterar** en modell per vecka i stället för att visa samma bil i månader, och åldern räknas ur årsmodellen (förut stod "fem år" hårdkodat, fel från 2027); plus **Euro 7 + batteripasset** — batterihälsokravet 80 % efter 5 år/10 000 mil och 72 % efter 8 år/16 000 mil från 29 november 2026, och det digitala batteripasset från 18 februari 2027. **De två ligger medvetet i EN rad**: karusellen visar en slide i taget, och delade upp hade läsaren sett golvet utan passet eller tvärtom. **Och de är två skilda förordningar** — hälsokravet är Euro 7 (EU 2024/1257), passet är EU:s batteriförordning (2023/1542); skriv aldrig att passet är en del av Euro 7); auto-roterar var 9:e sekund med mjuk crossfade-animation (slide glider upp + tonar in); klickbara punkter för manuell navigering. **Paus/spela-knapp** och **förloppslinje** (2026-08-18) — linjen fylls på 9 s, alltså samma takt som rotationen, och fryser mitt i loppet vid paus; utan den ser en pausad karusell likadan ut som en trasig. **Låst höjd:** behållaren mäts mot den högsta sliden vid uppstart och vid resize, annars hoppade kortet i storlek mellan en enradig text och Audi e-tron-stycket — och en slide som lämnar är `position:absolute`, så behållaren hann kollapsa mitt i övergången. **Punktraden bryter rad** (`flex-wrap`) — punkterna har `flex-shrink:0` och kan alltså inte krympa, så 20 fakta ger 286 px punkter mot 254 px innermått vid 320 px viewport och spillde över kortkanten innan wrappen fanns. 14 fakta rymdes, så felet syntes först när tipsen tillkom: **lägg till fler fakta → kontrollera 320 px igen**
- **Tips ur CarAdvice-insikterna** — CarAdvice skrapar åtta svenska motorpresskällor till en granskad insiktsdatabas (samma rader som driver bilkortens "Vad experterna säger" där); 153 av de 500 senaste rör laddning, batteri eller förbrukning. Nitton av dem är inlagda som statiska fakta här (sex i första omgången, åtta i den andra 2026-08-14, resten därefter), bland annat: förbrukning slår batteristorlek på långresa (Mercedes CLA 250+, 16,5 kWh/100 km och 80 mil på ett 14-minuters stopp), vad laddtiden faktiskt kostar (Volvo EX30, 80 mil på 59 minuters laddning), V2L + V2H som standard (VW ID. Cross), 800 V nedåt i prisklasserna (BYD Atto 3 Evo, 88 → 220 kW), B-läget som praktiskt knep (1–2 mils extra räckvidd) och WLTP-toppen med brasklapp (Mercedes EQS 450+, 925 km). **Urvalsregel: bara laddningsrelevanta rader om bilar som går att köpa idag** — kommande modeller hör hemma i CarAdvice kommande-kö (`insight_upcoming`), inte i en publik faktakarusell, så EX60- och Cupra Raval-raderna valdes bort trots bättre text. Källa anges per tips, som för de befintliga raderna. De handskrivna tipsen ovan hämtades manuellt via CarAdvice `GET /api/admin/insights?limit=500`. **Sedan 2026-09-27 fylls karusellen på automatiskt**: CarAdvice nattrutin skriver nya laddtips — så fort den ser ett nytt, rimligt och aktuellt, högst tre per natt, med siffrorna avstämda mot `ev_spec` — och `ev-app.js` hämtar dem från CarAdvice `GET /api/laddtips` och visar dem före de handskrivna. Texten kommer som ren text och escapas innan `**fetstil**` blir `<strong>`, så ett maskinskrivet tips kan aldrig bli HTML; två prov i `funfact-prov.js` låser det. Ett tips försvinner efter 180 dagar eller när insikten det vilar på underkänns
- **Bilvideor** — fjärde fliken i karusellavdelningen (2026-10-30): Alriks Bilars fem senaste videor ur kanalens öppna YouTube-flöde, shorts bortsorterade, sedan **månadens försäljningsvideor**, märkta "Försäljning", och sist handplockade videor (`BilvideoService.UTVALDA`, även från andra kanaler) märkta "Utvald". **Försäljningsvideorna kommer av sig själva** (2026-11-10): Studio Esses flöde läses också, och videor vars titel handlar om försäljningen (`BilvideoService.FORSALJNING`: "försäljningen", "bilar sålda", "nyregistrer", "bilmarknaden", "alla nya bilar" eller ett kvartal som "Q3 2026") visas, högst två och högst 40 dagar gamla. Ordet "sålda" ensamt räcker inte, eftersom "Sveriges mest sålda pickup" var en provkörning. Videon har hela topplistan, medan Vroom-fliken bara får de tre första när beskrivningen saknar listan, som i oktober. `GET /api/bilvideor`, cache sex timmar, senaste lyckade listan sparas i `bilvideor` och visas när flödet är nere. Miniatyren byggs av video-id:t, som måste se ut som ett YouTube-id
- **Automatisk elbilstopplista** — **sedan 2026-10-30 ur CarAdvice `GET /api/elbil-ranking`** (topp tio hittills i år ur Mobility Swedens månadsrapport) och synkad även vid varje uppvakning på Render, eftersom cron-jobbet den 6:e bara slår till om tjänsten råkar vara vaken. Reserven är den gamla vägen: `EvSalesRankSyncService` hämtar den 6:e varje månad 05:30 Stockholm (`EvSalesRankSyncScheduler`) elbilsvaruhuset.se:s inlägg "De 10 populäraste elbilarna i Sverige" via öppet WordPress REST-API (`wp-json/wp/v2/posts`, ingen bot-spärr till skillnad från carla.se) — källa Mobility Sweden, renodlat BEV (ingen laddhybrid-/bensinblandning). Tabellen (rank/modell/antal/pris/period) parsas ur riktiga HTML-`<table>`-celler, inte plattad text — modellnamn med siffror ("Polestar 4", "ID.7", "bZ4X") skulle annars blandas ihop med antalskolumnen. Ersätter hela tabellen varje körning (`ev_sales_rank`, ingen historik). Publikt `GET /api/ev-sales-rank`; manuell admin-trigger `POST /api/admin/sync-ev-sales-rank` (X-Admin-Key). Frontend bygger en dynamisk "Visste du att"-fakta av ettan/tvåan varje sidladdning — uppdateras alltså av sig själv utan kodändring.
- **Roterande faktatabeller** — alla fem tabeller cyklar som en karusell under en tydlig "💡 Visste du att?"-avgränsare: lägst uppmätt förbrukning (se nedan), värde för pengarna (km/100 tkr), snabbast DC-laddning, längst räckvidd och WLTP vs verklig räckvidd; föregående/nästa-pilar + punktnavigering + auto-rotate var 9:e sekund; crossfade-transition mellan slides; **Båda karusellerna ligger sedan 2026-08-18 i ett gemensamt område** (`.ev-carousel-area`) under EN rubrik, "💡 AI-tips & Visste du att" — förut låg stationslistan mellan dem, så den som ville jämföra tabellerna fick skrolla förbi fem stationskort varje gång. **Korten sätter `align-items:stretch`:** `.ev-funfact-card` har `align-items:flex-start`, vilket krympte kolumnbarnen så förloppslinjen och knappraden inte fyllde kortet och pilarna hamnade mitt i stället för vid kanterna; **paus/spela-knapp med förloppslinje;** **pausat läge överlever manuell bläddring** — den som pausat för att läsa en tabell kan klicka vidare utan att rotationen smyger igång igen; alla bilar scrollbara med sticky header; vald bil highlightad i blått och auto-scrollad till vid slide-byte; auto-scroll scrollar bara inne i tabellen (inte hela sidan) via `scrollTop` på tabellens scroll-container
- **Tabellen "Lägst uppmätt förbrukning"** — sju bilar ur [Autocars vardagstest](https://www.vibilagare.se/nyheter/volvo-ex30-sticker-ut-en-av-de-torstigaste-elbilarna), refererat av Vi Bilägare 2026-08-17: Ford Puma Gen-E 10,0 · Honda Super-N ~11 · BYD Dolphin Surf ~11 · Volvo ES90 bakhjulsdrift 12,4 · Mini Aceman 14,5 · Citroën ë-C3 15,5 · Volvo EX30 ER Single Motor 17,3 kWh/100 km. Metoden är fyra varv på en bana i 30–80 km/tim med två stopp per varv så att bilen hinner återvinna bromsenergi. Andra kolumnen räknar om till **kWh/mil**, som är måttet svenska förare faktiskt använder. **Egen tabell och inte en kolumn i de andra** av en konkret anledning: de fyra övriga räknar på WLTP ur `ev_spec`, alltså typgodkännande, medan detta är uppmätta värden ur ett enda test med en enda metod — i samma tabell hade de sett jämförbara ut utan att vara det. Poängen med raderna är att **småbil inte är samma sak som snål elbil**: EX30 drar 70 % mer än den ungefär lika stora Puma och 40 % mer än den betydligt större ES90. **Renault 4 och MG4 Urban saknas med flit** — artikeln kallar dem "nästan lika snåla" men ger dem ingen egen siffra, och ett påhittat mätvärde för att fylla en rad är samma fel som fabricerade priser i CarAdvice; de nämns i brödtexten i stället. Samma skäl till att Vi Bilägares egen EX30-långtestsiffra (22,1 kWh/100 km över ett testår med vintertest) står i texten och inte som en rad: annat test, annan skala. Testets egna brasklappar står utskrivna i kortet — förbrukningen är avläst ur bilarnas egna mätare, och alla bilar kördes inte i samma väder. **`kind` sätts explicit på moden** i stället för att läsas ur ikonen (`icon === '🎯'` förr), eftersom radlayouten då satt fast i en emoji och en ikonändring hade gett fel kolumner utan att något gick sönder
- **Livepriser** — Chargeprice API + statisk operatörstabell täcker de flesta svenska nätverk
- **NOBIL-integration** — hämtar antal laddpunkter per station (aktiveras med API-nyckel)
- **Interaktiv karta** — Leaflet + OpenStreetMap (gratis, ingen API-nyckel, serveras lokalt utan CDN-beroende) visas ovanför stationslistan; färgkodade markörer: 🟢 grön ≥100 kW, 🟠 orange ≥22 kW, 🟣 lila långsam; din position som blå cirkel; klicka markör för popup med kW, kontakttyp, pris och avstånd; zoomnivå 17
- **Ruttplanering** — kollapsbar panel "Planera rutt" under kontrollerna; GPS-position används automatiskt som start; ange bara destination (t.ex. "Göteborg"); backend beräknar antal laddstoppar (75 % av WLTP per etapp) och söker närmaste kompatibla station per hållplats via OCM; kartan visar hela rutten som en verklig väglinje via [OSRM](https://project-osrm.org/) med faktisk motorvägsgeometri (E4, E6 osv.), gul A-markör vid start, numrerade gula markörer vid laddstoppar, röd B-markör vid mål; rubrikraden visar vägavstånd och uppskattad körtid; faller tillbaka på streckad rak linje om OSRM är otillgänglig; OSRM och laddstationssökning körs parallellt — ingen extra väntetid
- **Stationer kollapsar vid ruttplanering** — när ruttresultat visas minimeras den lokala stationslistan automatiskt till en klickbar rad ("📍 X stationer nära dig · visa ▾"); kartan och ruttresultatet tar fokus; klick på raden återställer stationslistan
- **Proaktiv ruttchatt** — chatboten öppnas automatiskt och sammanfattar rutten och laddstoppet direkt när ruttplanering slutförts, utan att användaren behöver fråga; svaret streamar token för token och sparas i chatthistoriken. **Klarar bilen hela sträckan utan laddstopp bekräftar boten det uttryckligen** (t.ex. "Din ES90 klarar hela sträckan till Stockholm utan laddstopp") innan den ger reseråd — promptregeln är obligatorisk, inte valfri
- **AI-chattbot** ⚡ — flytande chattassistent driven av Groq. Knappen är en egen **el-gubbe i 3D** (2026-09-29): pärlvita rullar som en laddkabel i ringar, laddkontakt som antenn, grönt batteri med blixt på bröstet och en arm som vinkar med en gnista. Glans och skuggning i SVG:n ger djupet, en långsam vridning i perspektiv gör att den läser som en kropp, och hela knappen svävar upp och ner. Figuren är egen och ingen kopia av Michelingubben; polerad glassmorphism-design med öppningsanimation, grön pulserande online-indikator och underrubrik "AI • Laddning & Elbilar"; stödjer markdown i bot-svar (fetstil, listor); rensa-knapp i headern; svarar ENDAST på frågor om elbilar, laddning, räckvidd och stationer; smarta budgetregler (budget under 200 tkr → föreslår begagnade med prisintervall, rekommenderar aldrig ny bil >1,3x budgeten); stödjer flerturskonversation; max 10 frågor/minut per IP
- **Demoläge på chatboten** — utloggade får **3 gratis frågor** (chatboten är det enda som syns utan konto); en demobar visar "N gratis frågor kvar" och 4:e frågan visar en inloggnings-CTA. `ev_demo_count` i `localStorage`, inloggning verifieras mot CarAdvice `/api/auth/me` (`ca_token`, samma konto som övriga tjänster); lyssnar på inloggningspopupen (CA_LOGIN/CA_SUBSCRIBED/CA_LOGOUT). Omförsök och info-knappen räknas aldrig mot gränsen
- **Streaming-svar** — chattbotens svar strömmar direkt token för token via `/api/chat/stream` (SSE) utan att vänta på hela svaret; automatisk fallback till vanlig JSON-endpoint om webbläsaren saknar ReadableStream-stöd
- **Dynamiska follow-up chips** — efter varje svar visas 2–3 kontextuella snabbknappar baserade på svarsinnehållet (räckvidd, laddning, pris, bilmodeller)
- **Full appkontext till chattboten** — chatboten får automatiskt hela skärmens kontext: vald bil (batteri, DC, räckvidd, pris), laddtidskalkylatorn (från/till%, tid, kostnad, tillkommen räckvidd), planerad rutt (destination, alla laddstoppar med avstånd och pris), DC-ranking topp 3, räckvidsranking topp 3, AI-rekommendation och faktaruta visad på skärmen, och sedan 2026-12-13 **elprisläget** (`elprisKontext()`: elzon, elpris allt inräknat och spotpris per zon, billigaste kommande tid, närmaste publika laddare, riksnitt och vad kalkylens laddning kostar hemma mot publikt — allt inkl. moms, samma siffror som elprisremsan). Systemprompten svarar därför också på frågor om elpriser; saknas elpriset säger chatten det i stället för att gissa. Möjliggör naturliga följdfrågor på allt som visas
- **Prenumerationsinfo** — chatboten svarar korrekt på frågor om prenumerationen: 49 kr/mån inkluderar AI Bilrådgivning, AI EV Laddassistent och Bränslekostnadsberäkning
- **"Info & prenumeration"-knapp** — alltid synlig i chatten (även demobaren för utloggade); visar ett statiskt info-kort (ingen AI/backend-anrop, alltid gratis) med alla tre tjänster **obegränsade** för prenumeranter mot begränsade demoversioner + en Prenumerera-knapp som öppnar `subscribe.html?from=elbilsladdning`
- **Billigaste laddning** — vid fråga om billigaste laddning rekommenderas alltid hemmaladdning (~1,50–3,50 kr/kWh) först, följt av billigaste publik station i listan med namn, pris och avstånd
- **Ruttkontext** — om en rutt är planerad kan chattboten förklara varför ett specifikt laddstop valts, om bilen klarar sträckan utan stopp, och hur stopparna är utplacerade längs vägen
- **Laddtidskalkylator** — interaktiv kalkylator visas under sökresultaten: dra sliders "Ladda från X% till Y%" och se beräknad tid, kostnad och tillkommen räckvidd i realtid; använder vald bils batteristorlek och den närmaste DC-stationens effektiva kW. **Priset fixat 2026-09-29:** uträkningen letade bara bland de fem visade stationerna medan kortet redan visade närmaste snabbladdare i hela sökområdet (`nearestDc`), och priset kom bara från OpenChargeMaps fritext, som oftast är tom, så kalkylatorn skrev "Pris saknas". Nu räknar den på samma station som kortet, `nearestDc` får operatörens pris ur pristabellen (`ChargingController.medPris`, tre prov i `NarmasteDcTest`), och saknas priset ändå räknas kostnaden på riksgenomsnittet med etiketten "riksnitt X kr/kWh" utskriven. Chattboten får veta när kostnaden är ett snitt
- **Expandera-läge i chatten** — chevron-knapp i chattens header växlar mellan normalt bottenkort och stort läge: helskärmsark på mobil (FAB:en döljs), 560 px bred panel med full höjd på desktop. Läget sparas i `localStorage` (`ev-chat-max`) och överlever omladdning. Att FAB:en döljs bara när panelen både är expanderad och öppen är en ren CSS-regel — se nästa punkt
- **Klassbaserat chattillstånd** — chattens tillstånd bor i klasser, aldrig i inline `style.display`. Öppet/stängt är `body.ev-chat-open`, expanderat är `body.ev-chat-max`, och snabbknappsraden döljs med `.ev-chat-quick-off` när samtalet börjat. Poängen är att CSS då kan uttrycka villkor som JS annars måste hålla synkade: `body.ev-chat-open.ev-chat-max .ev-chat-fab-wrap { display: none }` döljer flytknappen exakt när panelen är både expanderad och öppen, och `body.ev-chat-max .ev-chat-quick:not(.ev-chat-quick-off)` tar tillbaka snabbknapparna i liggande expanderat läge utan att krocka med JS-tillståndet. Inline `display` vinner över hela cascaden, så varje CSS-regel på samma element hade blivit tyst verkningslös — det var den buggen som gjorde att snabbknapparna dök upp igen i liggande läge efter en rensning. Enda vägen in i öppet-läget är `chatIsOpen()` / `chatSetOpen()`
- **Mobilanpassad chattpanel** — chatten är ett bottenkort som lämnar sidan bakom synlig: höjdtaket är `min(440px, 58dvh)` (`dvh` så att mobilens adressfält inte spräcker höjden) och panelen spänner `left/right: 10px` i stället för fast bredd. Brytpunkten ligger på 640 px så att även bredare telefoner (Pixel 412 px, iPhone Pro Max 430 px) träffas. I liggande läge (`max-height: 480px`) sänks taket till `min(300px, 70dvh)` och snabbknapparna döljs
- **Bakgrund bakom appen** (2026-09-29) — `.ev-app` saknar egen botten, så WordPress-temats vita sektion syntes runt korten och den ljusa texten (källraden, "Tillåt platsåtkomst") gick knappt att läsa. `installeraBakgrund()` i `ev-app.js` ger sektionen appen står i en mörk botten med långsamt drivande glöd i appens färger (blått, grönt, lila) och ett svagt rutnät, och kontrollkortet blir frostat glas. Bara transform och opacity animeras. Lagret nollar `max-width` med flit: temats `is-layout-constrained` ger varje barn 672 px maxbredd, vilket först gav ett ljust band med raka kanter
- **Uppstartsskärmen** visar plattformen live: raden **☕🐘 Java 27 · PostgreSQL 18.x** läses ur `GET /api/system` (JVM:en och databasanslutningen), och foten har en Render-bricka med autodeployens branch och commit. En uppgradering syns av sig själv. CarAdvice nattrutin kontrollerar varje natt att uppgifterna stämmer (`scripts/splash-vakt.js`)
- **Mobilanpassad** — fungerar på iOS och Android
- **PWA-stöd** — `manifest.json` gör appen installerbar på Android/iOS via "Lägg till på startskärm"

---

## Teknikstack

| Del | Teknologi |
|-----|-----------|
| Backend | Spring Boot 4.2.0 / Java 27 |
| Hosting backend | Render (free tier, Docker) |
| Stationsdata | [Open Charge Map API](https://openchargemap.io) |
| Laddpunkter | [NOBIL API](https://info.nobil.no/api) — nordisk databas, ger antal kontakter per station |
| Livepriser | [Chargeprice API](https://chargeprice.app) (demo-nyckel) |
| AI | Groq (`openai/gpt-oss-20b`) |
| Karta | [Leaflet](https://leafletjs.com) 1.9.4 från unpkg + [OpenStreetMap](https://www.openstreetmap.org) — gratis, ingen API-nyckel |
| Frontend | Vanilla JS + CSS, inbäddat i WordPress |
| JS-hosting | **CarAdvice** (betald Render-plan, somnar aldrig) serverar `ev-app.js`, `ev-splash.js` och `ev-charging.js` — WP-blocket hämtar **ingenting** från den här tjänsten, som sover på gratisnivån |

> **Java 27 sedan 2026-09-22** (GA 15 september). Provat på riktigt innan det byttes: ren ombyggnad på JDK 27+35, klassfilsversion **71** och gröna tester — varken Mockito eller Byte Buddy behövde röras.
>
> Bygget kör på **Eclipse Temurin 27**: `eclipse-temurin:27-jdk` bygger, `eclipse-temurin:27-jre-alpine` kör och CI använder `distribution: 'temurin'`. Mellan 2026-09-22 och 2026-10-05 gick bygget på BellSoft Liberica, eftersom Temurin ännu inte hade publicerat några 27-avbildningar. Maven kommer fortfarande från **Maven-wrappern i repot** (3.9.16): `maven:3.9-eclipse-temurin-27` finns inte än, och wrappern hämtar Maven själv med wget, curl **eller bara java**.
---

## Tester & CI

**Automatiska versionsuppgraderingar** (sedan 2026-12-13): ett schemalagt Claude-jobb (dag 02 och 16, instruktioner i CarAdvice `docs/versionsuppgradering.md`) höjer patch- och minor-versioner i `backend/pom.xml` på grenen `auto/uppgradering` efter en Context7-koll och ett lokalt bygge. `.github/workflows/uppgradering-automerge.yml` mergar PR:en bara när CI är grönt och diffen enbart är versionsrader — ingen Java-version, ingen ny major, ingen nedgradering, inga andra filer — väntar sedan tills `/api/system` visar den nya commiten och `/api/health` svarar, och gör annars en revert-commit på main.

188 backendtester i fyra lager — ren logik, repository mot H2, HTTP-felvägar och controller-lagret (MockMvc, tjänsterna mockas). **Tabellen summerar till totalen**, så en klass som glöms bort syns som ett glapp:

| Testklass | Täcker |
|-----------|--------|
| `RouteServiceTest` (11) | Ruttmatte: haversine, stopp utifrån 75 % av räckvidden, stationsval per stopp. **Ett stopp utan laddare inom 15 km vidgar radien till 40 och sedan 80 km** (2026-10-11): stopp 1 på Stockholm–Göteborg hamnade mellan Flen och Katrineholm och föll bort tyst — "2 laddningar" över ett enda kort. Hittas ändå inget säger appen det |
| `CarSpecServiceTest` (8) | Entitetsmappning, dubblettdedup, kontakttyper (CCS/CHAdeMO), DB-fel → hårdkodad fallback, cache |
| `EvSpecRepositoryTest` (2) | Frågan mot en riktig databas (H2) och inte en mock: NULL i `car_type` räknas som elbil, och den gamla frågan tappade de otypade raderna |
| `OperatorPriceServiceTest` (20) | Operatörsmatchning, stationsnamnsfallback, OCM-placeholder ignoreras |
| `GroqServiceTest` (24) | Promptbygget (topplistor, stationslista, kostnadsjämförelse), fallbacksvar, 429-retry-parsning, sektionsextraktion. **Chattprompten får inte gissa specar ur modellnamnet** (2026-08-29): utan kontext svarade assistenten "1,2–1,3 timmar" på hur länge en **Volvo EX60** laddar från 0 % med 50 kW — räknat på ett **påhittat 60 kWh-batteri** hämtat ur namnet. Bilen har 112 kWh och tar 2 tim 14 min, vilket samma fråga MED kontext också svarade, så felet uppstår bara när ingen bil är vald. Två hål bakom det: prompten sa **"73 modeller i databasen"** medan tabellen bar **520**, och **batteristorleken fanns inte på en enda rad** i den — topplistorna bar kW, km och pris men aldrig kWh. Nu räknas antalet ur `cars.size()`, topplistorna bär `kWh batteri`, och en egen regel förbjuder att härleda batteriet ur namnet. **Bilar som nämns vid namn slås upp per fråga** (`namndaBilar`): kontexten bär bara den bil som är VALD i väljaren, så en fråga om en bil man inte valt hade inga siffror alls — och alla 520 rader får inte plats i prompten (Groqs tak är 8 000 tokens/minut). Blocket `NÄMNDA BILAR` byggs därför ur de **tre senaste ANVÄNDARraderna** (följdfrågan upprepar sällan namnet; assistentens egna svar genomsöks inte, annars hade en bil den själv råkat nämna bekräftat sig själv). Träffas på **hela namnet eller modellbeteckningen utan märke** — kravet är formulerat på vad som gör en beteckning unik, inte på ordlängd: siffra + bokstav räcker från två tecken (`i3`, `q4`, `ex30`), rena bokstäver kräver tre och att ordet inte är generiskt (`zoe`, `kona` — men aldrig `model`, som står på var enda Tesla-rad), och **en ensam siffra duger aldrig**, så `Polestar 2` kräver att märket står med. Märkesordet hoppas normalt över, men `MG4`/`MG5` bär modellen i första ordet och är inventerade som de enda två i tabellen som gör det. **Träffarna grupperas per familj och plockas varvat**, mätt mot de riktiga 520 namnen: "skillnaden mellan Škoda Enyaq och en ID.4?" ger 12 träffar och "Polestar 2 jämfört med Tesla Model 3" ger 8 — en rak lista hade fyllt taket (6) med den ena bilens varianter och kapat bort den andra ur en fråga som gäller båda. Familjen som stavades ut går först, så `Audi Q4 e-tron` inte trängs undan av `Audi e-tron GT` som fastnar på ordet e-tron. **Falsklarmen mättes till noll** på sex bilfria frågor, inklusive fällorna "ladda till 2 procent" och "vilken model är bäst". Prompten byggs numera på ETT ställe (`byggSysPrompt`) i stället för som två identiska kopior i `chat` och `chatStream` — streaming är normalvägen och den andra är reservvägen, alltså precis där en glidning märks sist |
| `GroqServiceHttpTest` (6) | HTTP-felvägar mot lokal stubbserver: 429 sätter kvotspärr + kortsluter nästa anrop, trasigt JSON ger fallback, sektionsparsning av lyckat svar |
| `EvSalesRankSyncServiceParseTest` (7) | Parsning av elbilsvaruhuset.se:s rankingtabell ur riktiga table/td-celler — modellnamn med siffror ("Polestar 4", "ID.7", "bZ4X") blandas inte ihop med antalskolumnen |
| `BlocketUsedPriceClientTest` (9) | Annonsfiltret: fel årsmodell faller även när Blocket själv påstår motsatsen, slitna exemplar faller på milgränsen, månadsavgifter och felskrivna priser faller, laddhybrider faller på bränslefiltret, och trimfiltret läser `model_specification` — inte rubriken — så procenten jämförs mot rätt nypris |
| `EvSalesRankSyncServiceHttpTest` (7) | Full synk mot lokal stubbserver: lyckad parsning+spara, tomt svar/saknad tabell/HTTP-fel ger ERROR utan att röra befintliga rader. **CarAdvice går först** (2026-10-30): elbilsvaruhuset.se stod still på januari–juni sedan juli, så rankingen läses nu ur CarAdvice `/api/elbil-ranking` (Mobility Swedens xlsx), och elbilsvaruhuset tar bara över när CarAdvice är nere eller svarar utan rader |
| `BilvideoServiceTest` (16) | Videokortet mot Alriks Bilars riktiga kanalflöde 2026-10-30 (15 poster, 7 shorts): de fem senaste vanliga videorna nyast först, **shorts känns igen på länken `/shorts/` även utan `#shorts` i titeln**, publiceringsdagen i svensk tid (23:30 UTC är nästa dag), utvalda videor efter de senaste och aldrig dubbelt, sparad lista när flödet är nere. **Försäljningsvideorna** mot Studio Esses riktiga flöden 2026-10-11 och 2026-11-10: oktobervideorna och Q3-videon hittas, pickup-provkörningen inte, en video faller bort dag 41, de står mellan de senaste och de utvalda, och ett nere flöde ger kortet utan dem. **En reserv sparad före fältet `forsaljning` ska gå att läsa**: Jackson 3 vägrade läsa in en saknad boolean, och provet fångade det innan det nådde drift |
| `BilvideoControllerTest` (2) | Att `/api/bilvideor` FINNS — samma läxa som `VroomControllerTest` — och att tomt är 200 med tom lista |
| `ChargingControllerTest` (13) | Billistans form, bilindexvalidering 400, prisberikning i stationsflödet, chattens rate limit → 429. **Stationssökningen kan inte längre hänga eller tiga** (2026-08-30). Symptomet var noll stationer i appen; uppmätt i drift gav identiska anrop växelvis 5 och 0 stationer, och **ett anrop stod öppet i över nio minuter utan att svara**. Tre fel i samma väg: (1) **ingen HTTP-klient hade tidsgräns** — `RestClient.create()` har varken anslutnings- eller lästidsgräns, så en tyst källa håller tråden i all evighet. `HttpTimeouts` ger nu 4 s/8 s till OCM, NOBIL, Chargeprice och API Ninjas, och 5 s/30 s till Groq, som skriver text och behöver mer tid. (2) **Inget tak på futurerna** — `KALLA_TAK_S = 12` gäller även om en källa hänger någon annanstans än i läsningen; det är svarstiden mot användaren som räknas. (3) **Ett gemensamt `catch` utan loggrad** kring båda källornas `get()` — grenarna är nu skilda åt och båda loggar. **Att felet var osynligt var det dyra:** Render-loggen såg frisk ut hela vägen och tjänsten svarade 200 med en glad AI-rekommendation ovanför tomrummet. Källorna väger dessutom olika — OCM ÄR stationslistan, NOBIL bidrar bara med antalet kontakter per station — så bara den ena får tömma svaret. (I praktiken var det alltid OCM: `NobilService` sväljer sina egna undantag och returnerar tom lista, så NOBIL-grenen kunde aldrig falla ut hit. Uppdelningen är alltså lika mycket till för att man ska KUNNA SE vilken källa som fallerat.) **Och tomt måste kunna SÄGA varför** — `sourceError` i `StationResponse` sätts BARA när källan fallerade, aldrig när den svarade med noll stationer. De två ser likadana ut i en tom lista men betyder motsatta saker, och gränssnittet visade förut ingenting alls i båda fallen: sidan såg färdig ut, och enda rimliga slutsatsen för den som läste den var att det inte finns laddare i närheten. Nu står det antingen "Laddstationsdatan (OpenChargeMap) svarar inte just nu" eller "Inga laddstationer som passar din bil inom 15 km". **Bakgrund: 2026-08-30 slutade OpenChargeMap svara helt** — mätt både från Render och från en helt annan uppkoppling: `/v3/poi/` UTAN nyckel svarar 403 på 0,09 s (värden lever), medan samma fråga MED giltig nyckel hängde i över 60 s, fem varianter i rad (nyckel i query och i header, `compact=true`, minimal fråga, `countrycode=SE`). Det är alltså källans dataväg som ligger nere, inte vår tjänst och inte nyckeln. |
| `FavoriteControllerTest` (5) | Dubblettskydd 409, ägarkontroll vid borttagning 404, spara/lista/ta bort |
| `VroomNewsServiceTest` (11) | Vrooms pressrum via Mynewsdesks RSS. **Fel årtal i en månadsrapports rubrik rättas** (2026-10-11): releasen från 1 september döptes i efterhand om till "Bilmarknaden augusti *2025*" fast texten gäller augusti 2026, och karusellen visade den som en ettårig nyhet. Rapporten publiceras alltid månaden efter den gäller, så bara året i en igenkänd "Bilmarknaden &lt;månad&gt; &lt;år&gt;"-rubrik skrivs om, aldrig något annat. **"Senaste månaden" räknas ur flödet, inte ur kalendern** — Vroom publicerar 2–4 gånger i månaden, så den 1:a i en ny månad hade en kalenderfråga gett en tom karusell i en vecka varje månad. Räcker nyaste månaden inte till tre slides fylls listan på bakåt, och etiketten blir då ett spann ("augusti–september 2026") eftersom "september" över en augustirad är fel om än bara med en rad. **Veckodagen får inte fälla en post** (fyndet som provet gav): `DateTimeFormatter.RFC_1123_DATE_TIME` validerar veckodagen och KASTAR när den inte stämmer med datumet, så en felskriven veckodag hade tagit bort nyheten helt och tyst — och en karusell som saknar den nyaste raden ser ut precis som en karusell i fas. Veckodagen strippas nu och resten tolkas om. Dessutom: utm-parametrarna följer inte med till länken, poster utan `pubDate` hoppas över (utan datum finns ingen månad att placera raden i), och ett tomt svar behåller källfälten så att "inget nytt" inte läser som "trasigt" |
| `VroomTopCarsServiceTest` (25) | Månadens tio mest registrerade elbilar. **Novembervideon hade bara löptext** (2026-12-04): varken lista eller "Mest sålda elbil i … var", bara "Volvo EX40 är fortsatt etta med 922 sålda bilar, men Tesla Model Y knappar in med 703 … Bakom dem ligger …", så appen låg kvar på oktober. Ettan med antal, tvåan med antal när texten säger det och resten i ordning läses nu, med perioden ur titeln; utan period eller med färre än tre bilar avstår den. **Bara de tre första i löptext räcker när listan saknas** (2026-11-04): oktobervideons beskrivning hade ingen lista, så appen låg kvar på Q3. Hela meningen med månad och år krävs, och antalet finns bara för ettan. **Ingressen slutar där presentatören börjar tala om sig själv** (samma dag): efter siffrorna fortsatte beskrivningen "Jag tittar också på Kia EV2 …", och det hör inte hemma i appen. En mening som börjar med *Jag*, *Vi* eller *Dessutom* klipps bort, och provet jämför hela ingressen i stället för bara början. **Den senaste lyckade listan sparas i databasen** (`vroom_topplista`, en rad, 2026-10-12): YouTubes kanalflöden gav 404 för ALLA kanaler, och eftersom tjänsten somnar på gratisplanen var minnescachen tom vid uppvakningen — kortet försvann fast listan funnits dagen innan. Nu visas den sparade listan, flödet provas igen efter 30 min, och ett databasfel fäller aldrig svaret (fem prov). **Kvartalsvideon utan antal vinner över förra månadens tabell** (2026-10-11): Q3-videon skrev bara "Topp 10: Volvo EX40, Tesla Model Y, …" i beskrivningen, så appen visade augusti kvar. Reservvägen läser namnen i ordning med `antal: null`, kräver en kvartalsperiod ("Q3 2026") och avstår vid ett namn i ett enda ord. Ingressen ("Tesla Model Y blev septembers mest sålda bil…") följer med, och kortet döljer antalskolumnen. Fixturen är det riktiga kanalflödet 2026-10-11. **Siffrorna är Vrooms, men de går inte att hämta hos Vroom:** pressreleasen ger marknaden i aggregat och modell-topplistan ligger i deras betalda verktyg (kontrollerat mot både pressrummet och web.vroom.nu 2026-09-17 — ordet "topplista" står där sex gånger, varje gång som en produktbeskrivning). Studio Esse publicerar listan i klartext varje månad med Vroom som uttalad källa, och YouTubes kanalflöde bär hela beskrivningen i `media:description`. **Listan är elbilar trots att källan skriver "personbilar"** — samtliga 25 rader är BEV och en etta på 731 bilar kan inte vara en marknad på ~20 000 i månaden. **`Element.text()` plattar ut radbrytningar**, vilket gjorde att ett radankrat mönster matchade exakt noll rader; texten läses med `wholeText()` och mönstret klarar dessutom en utplattad lista. Beskrivningen skrivs för hand varje månad, så både em-dash, en-dash och bindestreck godtas, liksom hårda och smala mellanslag i tusentalet. Modellnamn med siffror och tecken (`POLESTAR 4`, `C-HR+`, `RENAULT 5`) överlever, poster utan rubrikrad hoppas över (kanalen blandar in tester och nyheter) och en halv lista räknas inte — nio rader är ingen topplista. **En vakt bevakar att listan inte byter innebörd:** beviset för att den är elbilar är att Sveriges faktiska storsäljare SAKNAS — XC60, Golf och Yaris Cross finns inte på någon av de 25 platserna, och en lista över alla personbilar utan XC60 är inte en lista över alla personbilar. Dyker någon av dem upp loggas en varning, för då är appens rubrik fel. Den **fäller ingenting** — siffrorna är fortfarande riktiga, och att tiga om dem vore värre än en felaktig rubrik |
| `VroomControllerTest` (3) | Att Vroom-endpointerna FINNS. Provet skrevs efter att `/api/vroom-top-cars` svarade **404 i drift** trots 17 gröna prov på tjänsterna under: tjänsten var byggd och testad, men ingen controller hade skrivits, och ingenting i sviten gick via HTTP. Samma läxa som drift-provet för `ev-app.js` bär — ett prov som mäter delen bevisar inte att delen är ANSLUTEN. Båda vägarna prövas nu, och dessutom att ett tomt svar är **200 med tom lista och källan kvar**, aldrig 404: frontenden skiljer på "inget att visa" (ingen flik) och "trasigt", och ett felsvar hade fått kortet att se sönder ut |
| `CarlaIndexServiceTest` (6) | Carlas Elbilsindex ur pressrummets RSS, mot de riktiga flödena 2026-09-27 och 2026-10-11: bolagsnyheter räknas inte, siffrorna läses i alla tre formuleringarna. **Årtalet i rubriken är valfritt** — septemberindexet skrev bara "Elbilsindex september:" och hoppades över i sex dygn; året härleds ur publiceringsdatumet (decemberindexet i januari hör till året innan) |
| `ElbilsmarknadServiceTest` (17) | Ny- och begagnatpris ur Blockets annonser: sökordet, grannmodeller och annat bränsle faller, gamla Ioniq räknas inte som Ioniq 5, ett Blocket-fel cachas aldrig |
| `NarmasteDcTest` (6) | Laddtidskalkylatorns snabbladdare hittas även bakom fem AC-laddare (Jönköping 2026-09-27: "Ingen DC-station hittad" med en 85 kW-laddare 1,6 km bort) |
| `RouteControllerTest` (4) | Bilindexvalidering 400, ruttplanens JSON-form |

```bash
cd backend
mvn test
```

GitHub Actions ([maven.yml](.github/workflows/maven.yml)) kör testerna på varje push — badgen överst visar status.

---

## Prissättning

Laddpriser hämtas från tre källor i prioritetsordning:

| Källa | Prioritet | Beskrivning |
|-------|-----------|-------------|
| **Chargeprice — OCM-adapter** | 1 | Slår upp exakt station via OCM-ID (`data_adapter: "open_charge_map"`); mest träffsäkert |
| **Chargeprice — nätverksnamn** | 2 | Matchar operatörsnamn mot Chargeprice Going Electric-databas; fallback om OCM-ID ger inget |
| **OCM UsageCost-fält** | 3 | Finns ibland i Open Charge Map-data |
| **Statisk operatörstabell** | 4 | Priser utan abonnemang, uppdaterade 2026-06-13 |

Statisk tabell (utan abonnemang, avrundade): Recharge ~3,49, InCharge ~3,49, Circle K ~5,99, MER ~6,24, IONITY ~6,96, E.ON ~4,75, Allego ~6,50, Bee ~3,29 kr/kWh m.fl.
Priser markerade med `~` är ungefärliga — verifiera alltid hos respektive operatör.

---

## Projektstruktur

```
backend/                         Spring Boot-backend (Render)
  src/main/java/se/elitrobban/elbilsladdning/
    config/
      WebConfig.java                     Global CORS-konfiguration för /api/**
    controller/
      ChargingController.java            REST-endpoints /api/cars, /api/stations och /api/charging-price
      FavoriteController.java            CRUD /api/favorites — GET, POST, DELETE
      RouteController.java               GET /api/route-stations — ruttplanering med laddstoppar
      EvSalesRankController.java         GET /api/ev-sales-rank (publik) + POST /api/admin/sync-ev-sales-rank (X-Admin-Key)
    data/CarDatabase.java                73 bilmodeller med AC/DC-effekt, batteri, räckvidd och pris
    model/
      CarSpec.java                       Record — bilspecifikationer
      StationDto.java                    Record — laddstation med priser, laddpunktsantal och OCM-ID
      StationResponse.java               Record — API-svar med stationer, AI-råd, funfact och carFact (värderanking)
      RouteStop.java                     Record — ett laddstop i en rutt (ordning, km från start, station)
      RouteResponse.java                 Record — ruttplaneringssvar (vägavstånd, antal stopp, laddstoppar)
      FavoriteStation.java               JPA-entity — sparade favoritstationer (ev_favorites)
      EvSalesRankEntry.java              JPA-entity — senaste elbilstopplistan (ev_sales_rank), ersätts varje synk
    repository/
      FavoriteStationRepository.java     Spring Data JPA — findByUserId, existsByUserIdAndName
      EvSalesRankRepository.java         Spring Data JPA — findAllByOrderByRankAsc
    scraper/
      EvSalesRankSyncService.java        Elbilsrankingen ur CarAdvice (Mobility Sweden), reserv elbilsvaruhuset.se
      EvSalesRankSyncScheduler.java      Månadsvis synk — den 6:e 05:30 Stockholm
    service/
      OcmService.java                    Hämtar stationer från Open Charge Map
      NobilService.java                  Hämtar laddpunktsdata från NOBIL (nordisk databas)
      ChargepriceService.java            Livepriser via Chargeprice API
      OperatorPriceService.java          Statisk prislista för svenska operatörer (fallback)
      GroqService.java                   AI-rekommendation, "Visste du att" och chattbot via Groq
      RouteService.java                  Beräknar laddstoppar längs rutt med haversine + OCM-sökning per etapp
      ApiNinjasService.java              API Ninjas-integration (reserv)

elbilsladdning-web.html                  WordPress-snippet — HTML + CSS + script-taggar; innehåller ev-sub-bar och ev-content (display:none) som ev-charging.js kontrollerar. MÅSTE stämma med blocket i WP (se nedan)
  src/main/resources/static/
    ev-app.js                            All frontend-logik — serveras av CarAdvice (identisk kopia), aldrig av WordPress
    test.html                            Lokal testmiljö — öppnas via http://localhost:8080/test.html
```

> **WP-blocket i repot är facit för WP-sidan** (2026-10-06). Fixen från 08-20 (leaflet från unpkg,
> `ev-app.js` från CarAdvice) gjordes bara direkt i WordPress. När blocket klistrades om efter
> namnbytet 10-01 kom de gamla raderna tillbaka — leaflet från den sovande tjänsten, utan `defer` —
> och sidan visade bara rubriken under hela kallstarten, utan splash och utan väntetext. **Ändras
> något i WP-blocket ska samma ändring in i `elbilsladdning-web.html` samma dag.** Tre prov i
> `kallstart-prov.js` fäller repokopian om någon tagg hämtar från `elbilsladdning.onrender.com`.
> Lägg inte heller till någon egen `ev-splash.js`-rad: `ev-app.js` injicerar splashen från CarAdvice,
> och en `defer`-rad mot den sovande tjänsten får `ev-app.js` att vänta på uppvakningen (defer-skript
> körs i ordning).

> **OBS:** JavaScript ligger i `ev-app.js` och serveras av CarAdvice som en statisk fil.
> WordPress-snippeten innehåller inget inline-JS — WordPress HTML-encodar `&&` och andra operatorer
> i inline scripts vilket bryter JavaScript-syntaxen.

---

## Köra lokalt

```bash
cd backend
OCM_API_KEY=xxx GROQ_API_KEY=xxx mvn spring-boot:run
```

Obligatoriska miljövariabler: `OCM_API_KEY`, `GROQ_API_KEY`.  
Valfria: `NOBIL_API_KEY` (aktiverar laddpunktsantal per station), `CHARGEPRICE_API_KEY`, `APININJAS_API_KEY`.  
Se `application.properties` för fullständig lista.

Öppna sedan `http://localhost:8080/test.html` i webbläsaren — samma app som på live-siten men mot lokal backend.

### Chattbotten lokalt

`POST /api/chat` accepterar en konversationshistorik och returnerar ett AI-svar (JSON):

```json
POST http://localhost:8080/api/chat
{ "messages": [{ "role": "user", "content": "Vilken elbil laddar snabbast?" }] }
```

`POST /api/chat/stream` returnerar samma svar som SSE (token för token):

```
POST http://localhost:8080/api/chat/stream
→ Content-Type: text/event-stream
data: "Hyundai"
data: " IONIQ"
data: " 6"
...
data: [DONE]
```

### Ruttplanering för externa konsumenter

`GET /api/route-stations` fungerar nu även **utan `carIndex`** — externa konsumenter (Bilresas
kalkylator visar laddstopp för elresor över 25 mil) skickar `rangeKm` i stället (klampas till
100–800, default 400) och får en generisk elbil med alla kontakttyper. Stoppen prisberikas ur
operatörstabellen (`OperatorPriceService`) när OCM saknar pris.

```
GET /api/route-stations?startLat=57.71&startLon=11.97&endLat=59.33&endLon=18.07&rangeKm=400
```

### Snabbladdarpris för externa konsumenter

`GET /api/charging-price?lat=57.71&lon=11.97` — konsumeras av **Bilresas bränslekostnadskalkylator**
(⚡ Snabbladdare-chippen). Med koordinater: priset hos närmaste DC-station vars operatör finns i
`OperatorPriceService`-tabellen. Utan koordinater eller utan träff: riksgenomsnittet av tabellen
(aliasnycklar räknas en gång, gratisladdning exkluderas). Rate limit 30 anrop/h per IP.

```json
{ "source": "nearest-station", "priceKr": 5.99, "priceLabel": "~5,99 kr/kWh",
  "station": "Circle K Backaplan", "operator": "Circle K", "distanceKm": 1.4,
  "maxKw": 150, "avgNationalKr": 4.72 }
```

```json
{ "source": "national-average", "priceKr": 4.72, "avgNationalKr": 4.72 }
```

---

## Miljövariabler (Render)

| Variabel | Krävs | Beskrivning |
|----------|-------|-------------|
| `OCM_API_KEY` | ✅ | Open Charge Map API-nyckel |
| `GROQ_API_KEY` | ✅ | Groq API-nyckel för AI-rekommendationer |
| `DB_URL` | ✅ | JDBC-URL till PostgreSQL, t.ex. `jdbc:postgresql://host/db` |
| `DB_USER` | ✅ | PostgreSQL-användare |
| `DB_PASS` | ✅ | PostgreSQL-lösenord |
| `CHARGEPRICE_API_KEY` | ⚪ | Chargeprice API-nyckel (demo-nyckel fungerar) |
| `APININJAS_API_KEY` | ⚪ | API Ninjas (valfri reservkälla) |
| `NOBIL_API_KEY` | ⚪ | NOBIL API-nyckel — aktiverar antal laddpunkter per station (nordisk databas, aktivt konfigurerat) |
| `ADMIN_KEY` | ⚪ | Nyckel för `X-Admin-Key`-skyddade admin-endpoints (t.ex. `POST /api/admin/sync-ev-sales-rank`); saknas den nekas admin-anrop |
## Upphovsrätt och användning

Copyright © 2026 Robert Andersson Kopler. Alla rättigheter förbehållna.

Koden är märkt med upphovsmannens namn i flera lager: som `@author` i varje Java-klass,
överst i varje serverad JS-, HTML- och PHP-fil, i `NOTICE`, i konstanten
`Authorship.AUTHOR` och i HTTP-huvudet `X-Author` på varje svar från tjänsten.
`Authorship` kontrollerar vid uppstart att konstanten inte ändrats och loggar ett fel om
den har det. Kontrollen stänger **aldrig** av tjänsten — en vakt som fäller en tjänst i
drift för att en textsträng ändrats gör mer skada än den förhindrar.

**Du får** läsa koden, köra den lokalt, lära av den och låta dig inspireras av den i egna
studie- och portföljprojekt.

**Du får inte** sprida den vidare som din egen, publicera kopior av den, eller använda den —
helt eller delvis — i kommersiellt syfte eller i en tjänst som konkurrerar med denna.

Vill du använda något härifrån utanför de ramarna går det ofta bra — fråga först.

Att ta bort märkningen ur källkoden är tekniskt möjligt för den som har koden. Det som
skyddar upphovet är upphovsrätten och git-historiken; lagren ovan finns för att göra ett
intrång arbetsamt och synligt, inte omöjligt.
