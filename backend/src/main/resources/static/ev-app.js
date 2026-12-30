/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
(function () {
  const API = window.EV_API_URL || "https://elbilsladdning.onrender.com";

  // Elområdespriserna bor hos Bilresa. Egen värd med flit: det är den backenden som redan
  // har hämtningen från elprisetjustnu.se och timcachen, och en andra kopia av samma
  // integration hade glidit isär från den. Tjänsten ligger på gratisnivån och somnar —
  // svarar den inte visas raden helt enkelt inte, och det är hela felhanteringen.
  const BILRESA_API = window.EV_BILRESA_URL || "https://bilresa.onrender.com";
  const CARADVICE = window.EV_CARADVICE_URL || "https://caradvice.onrender.com";

  // Var FILERNA ligger — härlett ur var den här filen själv laddades ifrån.
  //
  // Skilt från API med flit: DATAN bor hos Elbilsladdning, som ligger på Renders
  // gratisnivå och somnar efter ~15 min, medan FILERNA serveras av CarAdvice som
  // ligger på betald plan och är vaken. Splashen är just det som ska synas MEDAN
  // datatjänsten vaknar — hämtas den från datatjänsten kommer den fram först när
  // den inte längre behövs.
  //
  // currentScript i stället för en hårdkodad värd: filen finns i två repon och måste
  // vara identisk i båda, så den måste fungera oavsett vem som serverar den.
  const ASSETS = (function () {
    var s = document.currentScript;
    if (s && s.src) { var i = s.src.lastIndexOf("/"); if (i > 0) return s.src.slice(0, i); }
    return "https://caradvice.onrender.com";
  })();

  // Rymden bakom ämneskartan, se evInitKarta: det som räknats fram sparas här.
  const evRymd = { dis: {}, ytor: {}, sken: {}, stjarnor: null };
  const EV_YTA_B = 256, EV_YTA_H = 96, EV_KLOT = 96;   // planetytans karta, och klotets bild, i pixlar

  // Auto-injicera uppstartssplashen. WP-sidan är en manuell kopia och laddar denna fil;
  // så här får den ev-splash.js utan att markupen behöver klistras om (samma mönster som
  // CarAdvice). Hoppar över om skriptet redan finns i sidan.
  (function injectSplash() {
    if (document.getElementById("ev-splash-js") ||
        document.querySelector('script[src*="ev-splash.js"]')) return;
    var s = document.createElement("script");
    s.id = "ev-splash-js";
    s.src = ASSETS + "/ev-splash.js";
    s.defer = true;
    (document.head || document.documentElement).appendChild(s);
  })();
  // Underrubriken sätts här, för WP-sidan är en manuell kopia av markupen.
  (function underrubrik() {
    const p = document.querySelector(".ev-app .ev-hero p");
    document.querySelectorAll(".ev-app .ev-label").forEach(function (l) { if (l.textContent.trim() === "Din elbil") l.textContent = "Välj elbil"; });
    if (p) p.innerHTML = "Laddning, räckvidd och köpråd för dig som funderar på elbil<span>, med en AI-chatbot som svarar direkt</span>";
  })();

  // ── Kallstartsvakt: hellre splash än halvtom sida ─────────────────────────
  //
  // Datatjänsten somnar, och en uppvakning tar ~15-30 s. Utan det här står besökaren
  // framför en sida som laddat men inte fyllts — och en tom sida ser ut som ett fel
  // medan en splash ser ut som att något händer.
  //
  // Probe med tidsgräns i stället för att mäta svarstiden: ett svar som dröjer ÄR en
  // kallstart, oavsett varför. Anropet väcker dessutom tjänsten, så väntan börjar
  // tidigare än om första riktiga datahämtningen fick göra det.
  //
  // Två vägar att visa splashen, för den kan ha hunnit olika långt: flaggan läses av
  // shouldShow() om splashskriptet ännu inte startat, och evReplaySplash() används om
  // det redan bestämt sig för att inte visa något. Guard mot att ta över ett lager
  // som redan ligger uppe.
  (function kallstartsvakt() {
    const TROSKEL_MS = 900;
    const larm = setTimeout(function () {
      window.EV_COLD_START = true;
      if (window.evReplaySplash && !document.querySelector(".ev-splash")) window.evReplaySplash();
    }, TROSKEL_MS);
    fetch(API + "/api/health", { cache: "no-store" })
      .catch(function () {})
      .then(function () { clearTimeout(larm); });
  })();

  // Splashen ska ligga kvar tills datan faktiskt finns, inte tills animationen råkar ta
  // slut. Utan signalen stängs den efter en fast tid, och vid en kallstart hann det bli
  // ~1,7 s där appen stod tom efteråt — precis det tomrum splashen fanns till för.
  //
  // BÅDE träff och miss signalerar. Ett misslyckat anrop är också ett slut på väntan, och
  // en splash som ligger kvar för data som aldrig kommer är värre än ingen splash alls.
  function evDataKlar() {
    if (window.EV_DATA_READY) return;
    window.EV_DATA_READY = true;
    try { window.dispatchEvent(new Event("ev-data-ready")); } catch (e) {}
  }
  window.evDataKlar = evDataKlar;

  // ── Landa i appen, inte i rubriken ────────────────────────────────────────
  //
  // WP-sidan börjar med sidhuvud, meny och en hero-rubrik; appen ligger under den.
  // Besökaren såg splashen släppa och landade sedan i en rubrik hen redan läst, och fick
  // leta rätt på appen själv. Nu rullas appen fram i stället — en gång, direkt efter
  // splashen, för ALLA besökare.
  //
  // Två vägar in, för splashen visas inte för alla: eventet `ev-splash-klar` från
  // ev-splash.js när lagret släpper scrollen, och ett tak som rullar ändå när ingen
  // splash dök upp (en återkommande besökare utan kallstart ser ingen). Taket ligger
  // EFTER kallstartsvaktens 900 ms — annars hade det rullat innan splashen hann
  // bestämma sig, och sedan rullat en andra gång när den ändå kom.
  let evRullningGjord = false;
  let evAnvandarenRullade = false;

  (function bevakaEgenScroll() {
    const EGNA_TANGENTER = { PageDown: 1, PageUp: 1, End: 1, Home: 1, ArrowDown: 1, ArrowUp: 1, " ": 1 };
    function egenRorelse(e) {
      // Splashen låser scrollen. Allt som händer MEDAN den ligger uppe är därför inget
      // val — bara ett hjul som snurrar mot ett låst dokument — och får inte räknas som
      // att besökaren tagit över.
      if (document.querySelector(".ev-splash")) return;
      if (e.type === "keydown" && !EGNA_TANGENTER[e.key]) return;
      evAnvandarenRullade = true;
    }
    ["wheel", "touchmove", "keydown"].forEach(function (t) {
      window.addEventListener(t, egenRorelse, { passive: true });
    });
  })();

  /** Sidhuvud som ligger kvar överst (sticky/fixed) och annars hade täckt appens topp. */
  function evFastHuvudHojd() {
    let hojd = 0;
    const kandidater = document.querySelectorAll('header, #wpadminbar, .site-header, [class*="sticky"]');
    for (let i = 0; i < kandidater.length; i++) {
      const el = kandidater[i];
      let pos = "";
      try { pos = getComputedStyle(el).position; } catch (e) { continue; }
      if (pos !== "fixed" && pos !== "sticky") continue;
      const r = el.getBoundingClientRect();
      if (r.top <= 4 && r.bottom > hojd) hojd = r.bottom;
    }
    return Math.min(hojd, 160);
  }

  function evAppensTopp() {
    return document.getElementById("ev-sub-bar") ||
           document.getElementById("ev-content") ||
           document.querySelector(".ev-app");
  }

  // Direktlänk till rutan "När lönar det sig att byta till elbil?" (2026-12-22). Bilresas chatt länkar hit.
  const EV_LANK_BYTA = location.hash === "#byta-till-elbil";

  /**
   * Rullar till bytesrutan. Sidan ritas om när källorna svarar, så läget rättas i tio sekunder
   * eller tills besökaren själv rullar, trycker eller skriver.
   */
  function rullaTillByta() {
    let kvar = 20, vila = 0;
    const klocka = setInterval(steg, 500);
    function sluta() { clearInterval(klocka); }
    ["pointerdown", "keydown"].forEach(function (t) { window.addEventListener(t, sluta, { once: true, passive: true }); });
    function steg() {
      if (evAnvandarenRullade || kvar-- <= 0) { sluta(); return; }
      if (vila-- > 0) return;                            // den mjuka rullningen pågår
      const ruta = Array.from(document.querySelectorAll(".ev-byta:not(.ev-plats)")).find(function (e) { return e.offsetHeight > 0; });
      if (!ruta) return;
      // Rutan ligger i en egen rullbar yta: ställ den överst där först, och rulla sedan sidan.
      const scen = ruta.closest(".ev-vid-scen");
      if (scen) scen.scrollTop += ruta.getBoundingClientRect().top - scen.getBoundingClientRect().top - 12;
      const fel = ruta.getBoundingClientRect().top - evFastHuvudHojd() - 12;
      if (Math.abs(fel) < 8) return;
      const mjukt = kvar === 19 && !evMindreRorelse();
      if (mjukt) vila = 2;
      window.scrollTo({ top: window.pageYOffset + fel, behavior: mjukt ? "smooth" : "auto" });
    }
    steg();
  }

  function rullaTillAppen() {
    if (evRullningGjord) return;
    evRullningGjord = true;
    if (EV_LANK_BYTA && !evAnvandarenRullade) { rullaTillByta(); return; }
    // En djuplänk och ett eget scrollval är båda uttryckta önskemål om var sidan ska stå.
    // De slår vårt förval — annars rycker sidan ifrån besökaren.
    if (location.hash || evAnvandarenRullade) return;
    const mal = evAppensTopp();
    if (!mal) return;
    const topp = mal.getBoundingClientRect().top + window.pageYOffset - evFastHuvudHojd() - 12;
    if (topp <= 8) return; // appen syns redan — rulla inte i sidled av ren vana
    try { window.scrollTo({ top: topp, behavior: evMindreRorelse() ? "auto" : "smooth" }); }
    catch (e) { window.scrollTo(0, topp); }
  }

  function evMindreRorelse() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  (function planeraLandning() {
    const TAK_MS = 1600;
    let planerat = false;
    function landa() {
      if (planerat) return;
      planerat = true;
      rullaTillAppen();
      evVackChatbotenNarSidanSyns();
    }
    window.addEventListener("ev-splash-klar", landa);
    setTimeout(function () {
      // Ligger splashen kvar sköter eventet ovan landningen — den vet när den släpper.
      if (document.querySelector(".ev-splash")) return;
      landa();
    }, TAK_MS);
  })();

  let state = { lat: null, lon: null, city: "", sort: "speed", carIndex: null, cars: [], filter: "all", operatorFilter: null, lastData: null, lastRoute: null, lastCalc: null, favorites: [], evSalesRank: [], stationsOpen: false, valueRetention: [], valueRetentionKalla: "", laddpriser: null, elzoner: [], elprisZon: {}, elprisHamtar: {}, elSnitt: {}, elSnittHamtar: {}, elkostnad: null, vroomTopp: null, vroomNyheter: null, bilvideor: null, begPris: null, vardeFakta: null };
  // Med vald bil visas bilens egna sidor först, och där syns inte bytesrutan.
  if (EV_LANK_BYTA) state.hubbAmne = "";
  // ===== PRISLOGIK BÖRJAR — ren, testas av backend/src/test/js/pris-prov.js =====
  //
  // Låg förut inline på TRE ställen (stationskorten, chattens stationskontext och
  // laddkalkylen) med var sin kopia av växelkursen. Tre kopior av ett tal som driver
  // betyder att en rättning missar två av dem — och det här är siffror användaren
  // ser som kronor, inte interna mellanvärden.
  //
  // Blocket mellan markörerna klipps ut av provfilen, så flytta inte markörerna utan
  // att köra `node backend/src/test/js/pris-prov.js`.

  /**
   * Växelkurs EUR→SEK för utländska laddpriser.
   *
   * Reserv tills dagens kurs från Riksbanken kommit med /api/charging-price (eurSek).
   */
  let EUR_SEK = 11.23;

  /**
   * Antaget hemmapris per kWh, för jämförelsen "+X kr jämfört med hemmaladdning".
   *
   * Spannet i texten är 1,50–3,50 kr/kWh beroende på elavtal; 2,00 är mitten nedåt och
   * medvetet försiktig — jämförelsen ska hellre underdriva vad du sparar än överdriva.
   */
  const HEMMA_KR_PER_KWH = 2.0;

  /** Naturvårdsverket, maj 2026: 1,11 kr per liter bensin om utsläppsrätten kostar 50 euro per ton. Marknaden avgör. */
  const ETS2_KR_PER_LITER = 1.11;
  const ETS2_KALLA = 'https://www.naturvardsverket.se/om-oss/aktuellt/nyheter-och-pressmeddelanden/2026/maj/utslappen-fran-svenska-branslebolagen-i-nya-utslappshandelssystemet-20-miljoner-ton/';
  /**
   * Elbilspremien (naturvardsverket.se/elbilspremien, kontrollerad 2026-12-22): 1 300 kr i 36 månader, plus 18 000 kr
   * i starttillägg när hushållets inkomst är under 50 % av medelinkomsten. Appen avgör aldrig vem som får den.
   */
  const ELBILSPREMIE = [[0, 'Ingen premie', ''], [1300 * 36, '46 800 kr', '1 300 kr i 36 mån'], [1300 * 36 + 18000, '64 800 kr', 'med starttillägg 18 000 kr']];
  const VANLIG_KWH_PER_MIL = 2;   // samma som i "Tanka eller ladda?", när ingen elbil är vald

  /**
   * Parkeringen kommer ovanpå laddpriset (2026-12-21). I ett parkeringshus betalar man för platsen
   * medan bilen laddar, och på en 11 kW-laddare blir det flera timmar: med 5 kr/tim kan
   * parkeringen bli en stor del av kostnaden. Vid ett köpcentrum är parkeringen ofta gratis en tid.
   *
   * Källorna har inga parkeringsuppgifter, så det här läses ur stationens namn och adress.
   * KANDA_PARKERINGAR har platser där vi vet villkoren; de går före de allmänna reglerna.
   *
   * @return {{text: string, avgift: boolean}|null}
   */
  const KANDA_PARKERINGAR = [
    { ord: "kungsmässan", text: "Gratis parkering ca 3 tim (köpcentrum)", avgift: false },
    // Kungsbacka kommuns gatuplatser: "Elkostnaden tillkommer utöver parkeringsavgiften" (kungsbacka.se, 2026-12-22)
    { ord: "storgatan - qwello", ort: "kungsbacka", text: "Parkeringsavgift tillkommer", avgift: true },
    { ord: "sankt gertrudsgatan", ort: "kungsbacka", text: "Parkeringsavgift tillkommer", avgift: true },
    { ord: "bissmarksgatan", ort: "kungsbacka", text: "Parkeringsavgift tillkommer", avgift: true },
    { ord: "hamntorget", ort: "kungsbacka", text: "Parkeringsavgift tillkommer", avgift: true }
  ];
  const PHUS_KR_PER_TIM = 5;   // vanlig timtaxa i p-hus i mindre städer; visas alltid som exempel
  function parkeringFor(s) {
    const text = ((s && s.name) || "") + " " + ((s && s.address) || "");
    const lower = text.toLowerCase();
    const kand = KANDA_PARKERINGAR.find(k => lower.includes(k.ord) && (!k.ort || lower.includes(k.ort)));
    if (kand) return { text: kand.text, avgift: kand.avgift };
    if (/\b(p-hus|phus|p-däck|parkeringshus|parkeringsdäck|garage)\b/.test(lower))
      return { text: "Parkeringsavgift tillkommer", avgift: true };
    if (/(köpcentrum|köpcenter|galleria|handelsplats|shopping|outlet|\bikea\b|\blidl\b|\bwillys\b|ica maxi|coop forum|\bmax\b)/.test(lower))
      return { text: "Parkeringen är ofta gratis en tid – se skyltningen", avgift: false };
    return null;
  }

  // Vad parkeringen ungefär kostar medan bilen laddar 20→80 %, vid PHUS_KR_PER_TIM. Null utan bil, och utomlands där taxan inte gäller.
  function parkeringUnderLaddning(s, car) {
    const p = parkeringFor(s);
    if (s.country && s.country !== 'SE') return null;
    if (!p || !p.avgift || !car?.batteryKwh || !(s.maxEffKw > 0)) return null;
    const isDC = String(s.connectorType || "").includes("DC");
    const kw = isDC ? Math.min(s.maxEffKw, car.maxDcKw || s.maxEffKw) : Math.min(s.maxEffKw, car.maxAcKw || 11);
    const tim = car.batteryKwh * 0.6 / kw / (isDC ? 0.75 : 1);   // DC går långsammare mot 80 %
    return { tim: Math.max(0.25, Math.round(tim * 4) / 4), kr: Math.round(Math.max(0.25, tim) * PHUS_KR_PER_TIM) };
  }

  function parkeringTag(s, car) {
    const p = parkeringFor(s);
    if (!p) return "";
    const u = parkeringUnderLaddning(s, car);
    const tid = u ? (u.tim < 1 ? Math.round(u.tim * 60) + " min" : String(u.tim).replace(".", ",") + " tim") : "";
    const titel = p.avgift
      ? "Du betalar för platsen medan bilen laddar." + (u ? ` Med ${PHUS_KR_PER_TIM} kr/tim blir ${tid} laddning (20→80 %) ca ${u.kr} kr extra.` : "")
      : "Kontrollera skyltningen på plats.";
    const farg = p.avgift ? "245,158,11" : "34,197,94";
    return `<span class="ev-park-tag" title="${titel}" style="font-size:.72rem;padding:2px 7px;border-radius:5px;` +
      `color:rgba(${farg},0.95);border:1px solid rgba(${farg},0.3);background:rgba(${farg},0.08)">` +
      `🅿️ ${p.text}${u ? ` · ~${u.kr} kr vid ${PHUS_KR_PER_TIM} kr/tim` : ""}</span>`;
  }

  /**
   * Tolkar ett laddpris från OpenChargeMap, som är fritext och inte ett belopp.
   *
   * {@code varEur} finns för att stationskorten visar det omräknade priset i stället för
   * råtexten just när källan angett euro — utan flaggan hade anroparen fått leta i strängen
   * en andra gång, och då är det två ställen som kan glida isär.
   *
   * @return {{krPerKwh: number|null, gratis: boolean, varEur: boolean}}
   */
  function tolkaLaddpris(raw) {
    const text = String(raw || "");
    const lower = text.toLowerCase();
    const gratis = lower.includes("gratis") || lower.includes("free");
    const varEur = text.includes("EUR");

    // Första talet i strängen. Notera att "1.234,56" INTE hanteras: OpenChargeMap skriver
    // inte tusentalsavgränsare i kr/kWh-priser, och att gissa på formatet gör mer skada
    // än nytta — ett felparsat pris blir en trovärdig men fel krona på skärmen.
    const traff = text.match(/\d+(?:[.,]\d+)?/);
    if (!traff) return { krPerKwh: null, gratis, varEur };

    const tal = parseFloat(traff[0].replace(",", "."));
    if (!isFinite(tal)) return { krPerKwh: null, gratis, varEur };

    return { krPerKwh: varEur ? tal * EUR_SEK : tal, gratis, varEur };
  }

  /** Vad en full laddning kostar, eller null när något saknas. Gratis ger null, inte 0. */
  function fullLaddningKr(batteryKwh, krPerKwh, gratis) {
    if (gratis || !batteryKwh || !krPerKwh) return null;
    return Math.round(batteryKwh * krPerKwh);
  }

  /** Verklig räckvidd i mil — WLTP minus 15 %, samma påslag som resten av appen. */
  function verkligaMil(rangeKm) {
    return rangeKm ? Math.round(rangeKm / 10 * 0.85) : null;
  }

  /** Kronor per mil, eller null när underlaget saknas. */
  function krPerMilAv(fullKr, mil) {
    return (fullKr && mil) ? Math.round(fullKr / mil) : null;
  }

  /** Vad samma laddning kostat hemma, och merkostnaden — null när stationen inte är dyrare. */
  function merKostnadMotHemma(batteryKwh, fullKr) {
    if (!batteryKwh || !fullKr) return null;
    const hemma = Math.round(batteryKwh * HEMMA_KR_PER_KWH);
    return fullKr > hemma ? fullKr - hemma : null;
  }

  /**
   * Energiskatt på el 2026, kr/kWh EXKL moms (Skatteverket: 36,0 öre från 2026-01-01).
   * Vissa kommuner i norra Sverige har 9,6 öre lägre skatt; det skiljer för lite för att
   * motivera en kommunlista, och hemmapriset är ändå en uppskattning.
   */
  const ENERGISKATT_KR = 0.36;

  /**
   * Rörlig överföringsavgift på elnätet, kr/kWh EXKL moms. Varierar per nätbolag, ungefär
   * 0,20–0,36 kr exkl moms för en villa 2026 (Vattenfalls enkeltariff 44,5 öre inkl moms,
   * Ellevio 26 öre inkl moms). Den FASTA nätavgiften räknas inte: den ändras inte av att
   * man laddar bilen, och det är marginalpriset kalkylatorn frågar efter.
   */
  const ELNAT_RORLIG_KR = 0.28;

  /**
   * Ungefärligt hemmapris per kWh: spot + energiskatt + rörlig nätavgift, plus 25 % moms.
   * Skatt och nätavgift kommer från CarAdvices {@code /api/elkostnad} (nattrutinen
   * kontrollerar dem varje måndag); konstanterna ovan är reserven när den inte svarar.
   */
  function hemmaprisKr(spotKr, skattKr, elnatKr) {
    if (spotKr == null || !isFinite(spotKr)) return null;
    const skatt = isFinite(skattKr) ? skattKr : ENERGISKATT_KR;
    const elnat = isFinite(elnatKr) ? elnatKr : ELNAT_RORLIG_KR;
    return Math.round((spotKr + skatt + elnat) * 1.25 * 100) / 100;
  }

  /**
   * Elområde uppskattat ur GPS-positionen. Gränserna följer inte breddgrader, så det här
   * är en grov karta, och därför går zonen att byta för hand i remsan. Ankarpunkterna:
   * Piteå/Arvidsjaur/Arjeplog SE1 men Skellefteå/Sorsele/Tärnaby SE2; Sundsvall SE2 och
   * Gävle SE3; Varberg/Jönköping/Västervik SE3 men Falkenberg/Halmstad/Växjö/Kalmar SE4.
   */
  function elzonFranPosition(lat, lon) {
    if (lat == null || lon == null || !isFinite(lat) || !isFinite(lon)) return null;
    if (lat >= 66.0 || (lat >= 65.0 && lon >= 18.0)) return "SE1";
    if (lat >= 61.5) return "SE2";
    if (lat >= 57.0) return "SE3";
    return "SE4";
  }
  /**
   * Laddtid på snabbladdare med en realistisk laddkurva (2026-12-13).
   *
   * Förut delades energin med toppeffekten, som om bilen laddade fullt ända till 100 %.
   * Användaren valde 10→100 % för MG ZS EV Long Range och fick 47 min, och chatten — som vet
   * att effekten sjunker — sa att 47 min gällde 10–80 %. Båda kunde inte ha rätt.
   *
   * Kurvan är en tumregel för andelen av toppeffekten i varje del av batteriet: nära full
   * effekt upp till hälften, sedan avtagande, och mycket långsamt sista tiondelen. Den ger
   * 10–80 % för en MG ZS EV Long Range (72,6 kWh, 92 kW) på 44 min, och 80–100 % lika lång tid
   * till — vilket stämmer med hur elbilar laddar.
   *
   * Kurvan gäller BILENS toppeffekt, och stationen är ett tak ovanpå: effekten i varje del är
   * min(station, bilens topp × andel). En bil som klarar 92 kW håller en 50 kW-stations fulla
   * effekt till 80 % — att sänka stationens 50 kW med kurvan gav 2,5 timme för 10→100 %.
   *
   * @returns {{min: number, tillAttiMin: number|null, over80Min: number}} null om något saknas
   */
  const LADDKURVA = [[0, 50, 0.85], [50, 80, 0.65], [80, 90, 0.35], [90, 100, 0.2]];
  function dcLaddtidMin(batteriKwh, franPct, tillPct, bilKw, stationKw) {
    if (!(batteriKwh > 0) || !(bilKw > 0) || !(tillPct > franPct)) return null;
    const tak = stationKw > 0 ? stationKw : Infinity;
    let timmar = 0, over80 = 0, till80 = 0;
    for (const [a, b, andel] of LADDKURVA) {
      const lo = Math.max(a, franPct), hi = Math.min(b, tillPct);
      if (hi <= lo) continue;
      const h = batteriKwh * (hi - lo) / 100 / Math.min(tak, bilKw * andel);
      timmar += h;
      if (a >= 80) over80 += h; else till80 += h;
    }
    return {
      min: Math.round(timmar * 60),
      tillAttiMin: tillPct > 80 && franPct < 80 ? Math.round(till80 * 60) : null,
      over80Min: Math.round(over80 * 60)
    };
  }
  // ===== PRISLOGIK SLUTAR =====

  let evMap = null;
  let evMapMarkers = [];
  let evRoutePolyline = null;

  (function injectStyles() {
    const s = document.createElement("style");
    s.textContent =
      // ── Layoutfix: "Årlig körsträcka" stack ut ur kortet ──────────────────────────
      // .ev-input är width:100% med 14 px vadd och 1 px kant, och WP-sidans CSS ger den
      // content-box. Bredden räknas då PÅ innehållet och vadden läggs utanpå: uppmätt 5 px
      // utanför kortet på desktop och 13 px på mobil, alltså synligt snett. Rutan bredvid
      // (.ev-select) hade redan border-box, så bara den ena stack ut — därav att det såg ut
      // som ett fel på just körsträckefältet.
      //
      // Fixen står HÄR och inte bara i elbilsladdning-web.html därför att WP-sidan är en
      // manuell kopia: en ändring i markupen syns inte förrän någon klistrar om blocket.
      ".ev-app .ev-input,.ev-app .ev-select,.ev-app .ev-controls{box-sizing:border-box;}" +
      ".ev-app .ev-input{max-width:100%;}" +
      // Rubriken som en låg rad (2026-12-20): ikon, namn och prenumerationsknapp. Grundstilen ligger
      // i WP-sidan och i ev-charging.js, därför !important på vadden.
      ".ev-app .ev-hero{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:1px 15px;text-align:left;margin:0 0 14px;padding:14px 18px!important;border-radius:18px;box-shadow:0 7px 0 #060d1d,0 18px 34px rgba(2,6,23,.4);}" +
      ".ev-app .ev-hero-icon{grid-row:1/3;display:grid;place-items:center;width:48px;height:48px;margin:0;font-size:25px;line-height:1;border-radius:14px;background:linear-gradient(160deg,#2563eb,#172554);border:1px solid rgba(147,197,253,.4);box-shadow:0 4px 0 #0b1533,inset 0 1px 0 rgba(255,255,255,.25);}" +
      ".ev-app .ev-hero h1{align-self:end;margin:0;font-size:clamp(1.06rem,2.6vw,1.45rem);line-height:1.25;text-align:left;}" +
      ".ev-app .ev-hero p{grid-column:2;align-self:start;max-width:none;margin:0;font-size:.86rem;line-height:1.45;text-align:left;}" +
      ".ev-app .ev-hero #ev-sub-bar{grid-column:3;grid-row:1/3;margin:0;}" +
      "@media (max-width:520px){.ev-app .ev-hero{gap:2px 11px;padding:12px!important;border-radius:16px;}.ev-app .ev-hero-icon{width:40px;height:40px;font-size:21px;border-radius:12px;}.ev-app .ev-hero h1{font-size:1rem;}.ev-app .ev-hero p{font-size:.78rem;line-height:1.4;}.ev-app .ev-hero p span{display:none;}.ev-app .ev-hero .ev-rundknapp{width:38px;height:38px;}}" +
      ".ev-sektion{padding-top:clamp(28px,4vw,48px)!important;}" +

      ".ev-op-chip{padding:4px 11px;border-radius:20px;border:1.5px solid rgba(59,130,246,0.2);background:rgba(59,130,246,0.06);color:rgba(147,197,253,0.7);font-size:.72rem;font-weight:600;cursor:pointer;transition:all .15s;white-space:nowrap;}" +
      ".ev-op-chip:hover{border-color:rgba(59,130,246,0.5);color:#93c5fd;background:rgba(59,130,246,0.12);}" +
      ".ev-op-chip.ev-op-active{border-color:rgba(59,130,246,0.6);color:#fff;background:linear-gradient(135deg,#1d4ed8,#2563eb);}" +
      ".ev-route-vag{display:grid;grid-template-columns:28px minmax(0,1fr) auto;gap:8px 10px;align-items:center;font-size:.88rem;color:#e6eeff;}.ev-route-vag i{font-style:normal;font-size:12px;font-weight:800;color:#fff;}.ev-route-vag>span{grid-column:2/-1;}" +
      ".ev-nara{margin-top:20px;padding-top:4px;border-top:1px solid rgba(147,197,253,.18);}#ev-nara-val{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:14px;margin-bottom:16px;}#ev-nara-val>div{min-width:0;}#ev-nara-val .ev-sort-row{flex-wrap:wrap;}#ev-nara-val .ev-sort-btn{flex:1 1 118px;}@media (max-width:480px){#ev-nara-ut .ev-fast-highlight{flex-wrap:wrap;}#ev-nara-ut .ev-fast-highlight-body{flex:1 1 150px;}}#ev-nara-val>div:first-child{grid-column:1/-1;}" +
      "#ev-route-result{font-size:.85rem;color:rgba(215,228,255,.88);margin-top:12px;}#ev-route-karta #ev-map{margin:14px 0 0!important;height:380px!important;}" +
      ".ev-route-input{flex:1;min-width:0;width:100%;box-sizing:border-box;padding:10px 13px;background:#060c1a;border:1.5px solid rgba(59,130,246,.2);border-radius:9px;color:#f0f4ff;font-size:.88rem;}" +
      ".ev-route-input:focus{outline:none;border-color:#3b82f6;}" +
      ".ev-route-input::placeholder{color:rgba(200,215,255,.35);}" +
      ".ev-route-btn{padding:10px 18px;background:linear-gradient(135deg,#1d4ed8,#2563eb);border:none;border-radius:9px;color:#fff;font-size:.82rem;font-weight:700;cursor:pointer;white-space:nowrap;}" +
      ".ev-route-btn:hover{opacity:.88;}" +
      ".ev-route-btn:disabled{opacity:.45;cursor:default;}" +
      ".ev-route-timeline{margin-top:14px;}" +
      ".ev-route-stop{display:flex;gap:12px;align-items:flex-start;margin-bottom:12px;}" +
      ".ev-route-dot{width:28px;height:28px;border-radius:50%;background:linear-gradient(135deg,#1d4ed8,#2563eb);border:2px solid #3b82f6;display:flex;align-items:center;justify-content:center;font-size:.7rem;font-weight:800;color:#fff;flex-shrink:0;margin-top:2px;}" +
      ".ev-route-dot.start{background:linear-gradient(135deg,#16a34a,#22c55e);border-color:#22c55e;}" +
      ".ev-route-dot.end{background:linear-gradient(135deg,#dc2626,#ef4444);border-color:#ef4444;}" +
      ".ev-route-line{width:2px;background:rgba(59,130,246,.25);margin:0 13px;flex-shrink:0;align-self:stretch;min-height:12px;}" +
      ".ev-route-info{flex:1;min-width:0;}" +
      ".ev-route-name{font-size:.88rem;font-weight:700;color:#f0f4ff;margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}" +
      ".ev-rutt-svar{display:grid;gap:8px;margin:14px 0 18px;}.ev-rutt-svar>div{padding:12px 14px;border-radius:12px;font-size:14px;line-height:1.5;color:#eaf1ff;background:rgba(34,197,94,.09);border:1px solid rgba(34,197,94,.3);}.ev-rutt-svar>.ladda{background:rgba(251,191,36,.09);border-color:rgba(251,191,36,.35);}.ev-rutt-svar strong{display:block;font-size:15px;color:#fff;}" +
      ".ev-rutt-not{font-size:12.5px;line-height:1.5;color:rgba(215,228,255,.72);margin:4px 0 12px;}#ev-route-result .ev-route-name{white-space:normal;}#ev-route-result .ev-route-meta{font-size:12.5px;color:rgba(215,228,255,.75);}" +
      ".ev-route-meta{font-size:.75rem;color:rgba(200,215,255,.55);}" +
      "@media(max-width:500px){" +
      ".ev-station-body{padding:10px 10px!important;gap:0 8px!important;grid-template-columns:auto 1fr!important;}" +
      ".ev-rank{grid-row:1/4!important;width:24px!important;height:24px!important;font-size:.68rem!important;}" +
      ".ev-station-name{white-space:normal!important;font-size:.9rem!important;line-height:1.3!important;}" +
      ".ev-station-addr{white-space:normal!important;font-size:.73rem!important;line-height:1.3!important;}" +
      ".ev-station-tags{gap:4px!important;margin-top:5px!important;}" +
      ".ev-station-right{grid-column:2!important;grid-row:3!important;flex-direction:row!important;align-items:center!important;justify-content:flex-start!important;gap:8px!important;flex-wrap:wrap!important;margin-top:4px!important;}" +
      ".ev-dist{font-size:.73rem!important;}" +
      ".ev-price-badge{font-size:.72rem!important;padding:2px 7px!important;}" +
      ".ev-fav-btn{margin-top:0!important;}" +
    "}" +
    ".ev-section-divider{display:flex;align-items:center;gap:10px;margin:20px 0 4px;}" +
    ".ev-divider-line{flex:1;height:1px;background:linear-gradient(90deg,transparent,rgba(251,191,36,0.4),transparent);}" +
    ".ev-divider-badge{background:rgba(251,191,36,0.1);border:1px solid rgba(251,191,36,0.3);border-radius:20px;padding:3px 14px;font-size:11px;font-weight:700;color:#fbbf24;letter-spacing:0.06em;white-space:nowrap;}" +
    ".ev-fact-nav{background:rgba(59,130,246,0.08);border:1.5px solid rgba(59,130,246,0.2);border-radius:8px;color:rgba(147,197,253,0.7);font-size:20px;width:32px;height:32px;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:all .15s;padding:0;line-height:1;}" +
    ".ev-fact-nav:hover{background:rgba(59,130,246,0.2);color:#93c5fd;}" +
    ".ev-fact-dot{width:8px;height:8px;border-radius:50%;border:none;background:rgba(147,197,253,0.2);cursor:pointer;padding:0;transition:all .25s;flex-shrink:0;}" +
    ".ev-fact-dot.ev-fact-dot-active{background:#3b82f6;width:20px;border-radius:4px;}" +
    // Paus/spela-knappen har TEXT och inte bara en ikon. En ensam ⏸-symbol är gissningsbar
    // men inte självklar, och knappen finns just för den som vill stanna upp och läsa en
    // tabell i lugn och ro — då ska den inte kräva en gissning till.
    ".ev-fact-play{display:inline-flex;align-items:center;gap:7px;background:rgba(59,130,246,0.08);border:1.5px solid rgba(59,130,246,0.2);border-radius:999px;color:rgba(147,197,253,0.85);font-size:12px;font-weight:600;height:32px;padding:0 14px;cursor:pointer;transition:all .15s;line-height:1;white-space:nowrap;font-family:inherit;}" +
    ".ev-fact-play:hover{background:rgba(59,130,246,0.2);color:#93c5fd;}" +
    // Pausat läge byter färg till samma gula som avdelarens badge, så det syns på en meter
    // att karusellen står still med flit och inte har hängt sig.
    ".ev-fact-play[aria-pressed='true']{background:rgba(251,191,36,0.12);border-color:rgba(251,191,36,0.38);color:#fbbf24;}" +
    ".ev-fact-play-icon{font-size:11px;line-height:1;}" +
    // Förloppslinjen gör pausen begriplig: utan den ser en pausad karusell exakt likadan ut
    // som en trasig. Den fylls på 9 s, alltså samma intervall som rotationen, och fryser
    // mitt i sitt lopp när man pausar.
    // Stationslistans öppna-knapp. Full bredd och tydlig text — den ersätter innehåll som
    // låg framme förut, så den får inte gå att missa.
    // Karusellområdet: en tonad ram som håller ihop de två korten till EN sak. Utan den
    // läste de som två lösryckta rutor mitt i resultatlistan.
    ".ev-carousel-area{background:linear-gradient(180deg,rgba(251,191,36,0.05),rgba(251,191,36,0));border:1px solid rgba(251,191,36,0.16);border-radius:16px;padding:15px 13px 7px;margin:22px 0 6px;}" +
    ".ev-carousel-head{display:flex;align-items:center;gap:11px;padding:0 3px 13px;}" +
    ".ev-carousel-head-icon{font-size:19px;line-height:1;flex-shrink:0;filter:drop-shadow(0 0 9px rgba(251,191,36,0.5));}" +
    ".ev-carousel-head-title{font-size:14px;font-weight:800;color:#fbbf24;letter-spacing:0.02em;line-height:1.2;}" +
    ".ev-carousel-head-sub{font-size:11.5px;color:rgba(147,197,253,0.55);margin-top:3px;line-height:1.35;}" +

    // --- Flikarna i karusellavdelningen -------------------------------------
    // Ligger där rubriken låg, med samma luft under. Aktiv flik bär avdelningens gula ton, så
    // det syns vilken av de två man tittar på utan att läsa texten.
    ".ev-flikar{display:flex;flex-wrap:wrap;gap:7px;padding:0 2px 14px;}" +
    ".ev-flik{display:inline-flex;align-items:center;gap:7px;padding:8px 14px;border-radius:999px;"
      + "border:1.5px solid rgba(251,191,36,.18);background:rgba(251,191,36,.05);"
      + "color:rgba(200,215,255,.62);font-size:12.5px;font-weight:700;font-family:inherit;"
      + "cursor:pointer;transition:all .16s;white-space:nowrap;}" +
    ".ev-flik:hover{border-color:rgba(251,191,36,.4);color:rgba(251,191,36,.85);}" +
    ".ev-flik-aktiv{background:rgba(251,191,36,.14);border-color:rgba(251,191,36,.55);color:#fbbf24;}" +
    ".ev-flik:focus-visible{outline:2px solid rgba(251,191,36,.6);outline-offset:2px;}" +
    "@media (max-width:420px){.ev-flik{font-size:11.5px;padding:7px 11px;}}" +

    // --- Laddtidskalkylatorn -------------------------------------------------
    // Laddsidan, elpriset och rutten i ämneskartan: tjocka plattor med samma form.
    "[data-verktyg][hidden],.ev-vid-scen[hidden]{display:none!important;}" +
    ".ev-lad,.ev-vid-vagg .ev-elpris-remsa,.ev-route-panel{margin:0 0 20px;border-radius:16px;padding:16px;background:linear-gradient(160deg,#14233f,#0a1326 70%);border:1px solid rgba(147,197,253,.22);"
      + "box-shadow:0 9px 0 #060d1d,0 10px 0 rgba(147,197,253,.16),0 24px 40px rgba(0,0,0,.5);}" +
    ".ev-lad-huvud{margin-bottom:12px;}.ev-lad-huvud strong{display:block;font-size:18px;line-height:1.25;color:#fff;}.ev-lad-huvud span{font-size:12.5px;color:rgba(205,222,255,.8);}" +
    ".ev-lad-scen{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:16px;align-items:center;margin-bottom:16px;padding:14px;border-radius:13px;"
      + "background:radial-gradient(70% 90% at 35% 40%,rgba(34,197,94,.2),transparent 70%),rgba(4,9,22,.6);}" +
    ".ev-lad-bild{width:100%;height:auto;display:block;filter:drop-shadow(0 10px 12px rgba(0,0,0,.45));}" +
    ".ev-lad-strale{stroke-width:calc(var(--strale,9)*.4);stroke-dasharray:13 7;stroke-linecap:round;animation:ev-lad-strale var(--fart,.6s) linear infinite;filter:drop-shadow(0 0 4px #facc15);}" +
    ".ev-lad-strom{stroke-width:2.6;stroke-dasharray:5 15;stroke-linecap:round;animation:ev-lad-strale var(--fart,.6s) linear infinite;}" +
    "@keyframes ev-lad-strale{to{stroke-dashoffset:-20}}" +
    "#ev-lad-fyll{transform-box:fill-box;transform-origin:left;animation:ev-lad-fyll var(--fyll,5s) linear infinite;}" +
    "@keyframes ev-lad-fyll{from{transform:scaleX(.03)}80%,to{transform:scaleX(1)}}" +
    ".ev-lad-fakta{display:grid;gap:10px;}.ev-lad-fakta>div{padding:10px 12px;border-radius:11px;background:color-mix(in srgb,var(--ton) 11%,#0c172d);border:1px solid color-mix(in srgb,var(--ton) 35%,transparent);}" +
    ".ev-lad-fakta strong{display:block;font-size:25px;line-height:1.1;font-weight:800;color:var(--ton);font-variant-numeric:tabular-nums;}.ev-lad-fakta b{display:block;font-size:13px;color:#fff;margin:3px 0 2px;}" +
    ".ev-lad-fakta small{display:block;font-size:12px;line-height:1.45;color:rgba(215,228,255,.82);}" +
    ".ev-lad-fraga{font-size:13px;font-weight:700;color:#fff;margin-bottom:8px;}" +
    ".ev-lad-satt{display:grid;gap:8px;margin-bottom:14px;}" +
    ".ev-lad-satt button{display:grid;grid-template-columns:26px 158px 1fr 92px 76px;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:9px 12px;font:inherit;font-size:13px;text-align:left;color:#e6eeff;cursor:pointer;"
      + "border-radius:11px;background:linear-gradient(180deg,#1b2b4c,#13203b);border:1px solid rgba(147,197,253,.2);box-shadow:0 4px 0 #070e1e;transition:transform .12s,box-shadow .12s,border-color .12s;}" +
    ".ev-lad-satt button:hover{border-color:rgba(134,239,172,.6);}.ev-lad-satt button:focus-visible{outline:2px solid #fde68a;outline-offset:2px;}" +
    ".ev-lad-satt button[aria-pressed='true']{transform:translateY(3px);box-shadow:0 1px 0 #070e1e,0 0 18px rgba(34,197,94,.35);border-color:#4ade80;background:linear-gradient(180deg,#14532d,#0d3a20);}" +
    ".ev-lad-satt i{font-style:normal;font-size:19px;line-height:1;}.ev-lad-namn{font-weight:650;}.ev-lad-namn small{display:block;font-weight:500;font-size:11.5px;color:rgba(205,222,255,.78);}" +
    ".ev-lad-satt b{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;color:#fff;}.ev-lad-satt .ev-lad-kr{color:#86efac;}" +
    ".ev-lad-stapel{height:9px;border-radius:99px;background:rgba(255,255,255,.09);overflow:hidden;}.ev-lad-stapel em{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#16a34a,#86efac);}" +
    ".ev-lad-rutor{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:10px;text-align:center;}" +
    ".ev-lad-rutor strong{display:block;font-size:23px;line-height:1.2;font-weight:800;font-variant-numeric:tabular-nums;}.ev-lad-rutor span{font-size:11.5px;line-height:1.35;color:rgba(205,222,255,.8);}" +
    ".ev-lad-not{margin-top:11px;padding-top:10px;border-top:1px solid rgba(147,197,253,.16);font-size:12.5px;line-height:1.6;color:rgba(220,232,255,.88);}" +
    ".ev-lad-not button{font:inherit;font-size:12px;font-weight:600;padding:4px 10px;margin-left:4px;border-radius:999px;cursor:pointer;color:#fcd34d;background:rgba(251,191,36,.1);border:1px solid rgba(251,191,36,.4);}" +
    ".ev-lad-not button:hover,.ev-lad-not button:focus-visible{background:#fbbf24;color:#1c1400;outline:none;}" +
    ".ev-lad-mellan{margin:20px 0 10px;font-size:15px;font-weight:700;color:#fff;}" +
    ".ev-lad-tips{display:flex;flex-wrap:wrap;gap:18px 16px;margin-bottom:22px;}" +
    ".ev-lad-tips>div{flex:1 1 205px;min-width:0;box-sizing:border-box;display:flex;flex-direction:column;gap:7px;padding:12px 13px;border-radius:12px;background:linear-gradient(165deg,color-mix(in srgb,var(--ton) 15%,#12203c),#0c162b 65%);"
      + "border:1px solid color-mix(in srgb,var(--ton) 36%,transparent);box-shadow:0 8px 0 color-mix(in srgb,var(--ton) 16%,#050a17),0 9px 0 rgba(255,255,255,.07),0 20px 28px rgba(0,0,0,.42);}" +
    // Fyra kort står två och två, tre kort på en rad.
    "@media (min-width:641px){.ev-lad-tips>div:nth-last-child(4):first-child,.ev-lad-tips>div:nth-last-child(4):first-child~div{flex-basis:calc(50% - 8px);}}" +
    ".ev-k3{transform-style:preserve-3d;transform:perspective(900px) rotateX(var(--rx,0deg)) rotateY(var(--ry,0deg));transition:transform .18s ease-out;}" +
    ".ev-k3:hover>strong,.ev-k3:hover>.ev-elpris-varde{transform:translateZ(22px);}.ev-k3:hover>.ev-p3{transform:translateZ(32px);}" +
    ".ev-p3{--ph:66px;--b:24px;display:flex;justify-content:space-around;gap:6px;margin-top:auto;padding-top:4px;}.ev-lad-tips .ev-p3{--ph:82px;--b:28px;}" +
    ".ev-p3-del{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;gap:3px;text-align:center;font-size:11.5px;line-height:1.3;color:rgba(215,228,255,.88);}" +
    ".ev-p3-scen{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;width:100%;height:calc(var(--ph) + 54px);padding-bottom:17px;box-sizing:border-box;perspective:640px;perspective-origin:50% 0;}" +
    ".ev-p3-scen b{margin-bottom:13px;font-size:14px;font-weight:800;color:#fff;white-space:nowrap;font-variant-numeric:tabular-nums;}" +
    ".ev-k3:hover .ev-pelare{transform:rotateX(-13deg) rotateY(24deg);}" +
    ".ev-lad-tips strong{display:flex;align-items:center;gap:8px;font-size:13.5px;color:#fff;}.ev-lad-tips i{font-style:normal;font-size:18px;}.ev-lad-tips .ev-st-bar i{font-size:0;}" +
    ".ev-byta{padding:16px;margin:0 0 20px;border-radius:16px;background:linear-gradient(165deg,#1b2a4d,#0c162b 70%);border:1px solid rgba(251,191,36,.38);box-shadow:0 8px 0 #060d1d,0 20px 28px rgba(0,0,0,.4);text-align:left;}" +
    ".ev-byta-kort{display:block;transform:none!important;animation:none!important;}.ev-byta-kort::before{display:none;}.ev-byta-kort .ev-byta{margin:0 0 10px;}" +
    ".ev-byta-rubrik{display:flex;align-items:center;gap:9px;font-size:17px;line-height:1.3;color:#fff;margin-bottom:12px;}.ev-byta-rubrik i{font-style:normal;font-size:22px;}" +
    ".ev-byta-in{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px 14px;}.ev-byta-in label>span:first-child{display:block;font-size:12.5px;color:rgba(215,228,255,.9);margin-bottom:5px;}" +
    ".ev-byta-falt{display:flex;align-items:center;gap:8px;padding:0 11px;border-radius:10px;background:#0a1326;border:1px solid rgba(147,197,253,.35);}.ev-byta-falt:focus-within{border-color:#fbbf24;}.ev-byta-falt em{font-style:normal;font-size:12px;white-space:nowrap;color:rgba(205,222,255,.8);}" +
    ".ev-byta-falt input{flex:1;min-width:0;width:100%;padding:10px 0;border:0;outline:0;background:none;color:#fff;font:700 17px/1.2 inherit;font-family:inherit;}" +
    ".ev-byta-premie{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;}.ev-byta-premie>span{flex:1 0 100%;font-size:12.5px;color:rgba(215,228,255,.9);}.ev-byta-premie button{flex:1 1 90px;min-width:0;padding:8px 6px;border-radius:10px;cursor:pointer;font:inherit;color:#fff;background:#0a1326;border:1px solid rgba(147,197,253,.35);}" +
    ".ev-byta-premie button b{display:block;font-size:14px;}.ev-byta-premie button small{display:block;font-size:11px;line-height:1.3;color:rgba(215,228,255,.82);}.ev-byta-premie button[aria-pressed='true']{border-color:#f0abfc;background:#4a1d5c;}.ev-byta-premie button:focus-visible{outline:2px solid #fde68a;outline-offset:2px;}" +
    ".ev-byta .ev-lad-rutor{grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:14px 12px;}.ev-byta .ev-lad-rutor span{display:block;margin-top:3px;font-size:12px;}.ev-byta-skala{max-width:470px!important;margin:14px auto 4px!important;}.ev-byta-svar{margin:6px 0 14px;font-size:14.5px;line-height:1.55;color:#eaf1ff;}.ev-byta-svar b{color:#fde047;}" +
    ".ev-resa{margin:4px 0 16px;}.ev-resa svg{display:block;width:100%;max-width:560px;height:auto;margin:auto;}.ev-resa text{font-size:11px;font-weight:700;fill:#d7e4ff;}.ev-resa small{display:block;margin-top:4px;text-align:center;font-size:12.5px;color:rgba(215,228,255,.88);}" +
    ".ev-resa-tal{margin-bottom:10px;text-align:center;}.ev-resa-tal b{display:block;font-size:34px;font-weight:900;line-height:1.1;font-variant-numeric:tabular-nums;text-shadow:0 0 24px currentColor;}.ev-resa-tal span{font-size:13px;color:rgba(225,235,255,.92);}" +
    ".ev-resa-p{transform-box:fill-box;transform-origin:50% 100%;animation:ev-resa-upp .55s cubic-bezier(.3,1.4,.5,1) backwards;}.ev-resa-p.ner{transform-origin:50% 0;}@keyframes ev-resa-upp{from{transform:scaleY(0);}}" +
    ".ev-resa-glod{transform-box:fill-box;transform-origin:center;animation:ev-resa-glod 2s ease-in-out infinite;}@keyframes ev-resa-glod{0%,100%{opacity:.2;transform:scale(.8);}50%{opacity:.5;transform:scale(1.25);}}.ev-resa-stjarnor circle{animation:ev-resa-blink 3s ease-in-out infinite;}.ev-resa-stjarnor circle:nth-child(2n){animation-delay:1.4s;}@keyframes ev-resa-blink{50%{opacity:.25;}}" +
    ".ev-sedd .ev-resa-p{animation:none;}.ev-byta-dra{margin-top:16px;}.ev-byta-dra[hidden],.ev-byta-snabb button[hidden]{display:none;}.ev-byta-dom{margin:0 auto;width:fit-content;padding:8px 16px;border-radius:99px;font-size:14.5px;font-weight:800;text-align:center;color:#fff;background:#9f1239;transition:background .25s;}[data-lage='hemma'] .ev-byta-dom{background:#166534;}[data-lage='alltid'] .ev-byta-dom{background:#15803d;box-shadow:0 0 22px rgba(74,222,128,.55);}" +
    ".ev-byta-matare{position:relative;max-width:470px;margin:8px auto 0;}.ev-byta-matare .ev-byta-skala{margin:0!important;}.ev-byta-matare input{position:absolute;top:36%;left:calc(2.941% - 20px);width:calc(94.118% + 40px);height:36%;margin:0;padding:0;cursor:grab;background:none;-webkit-appearance:none;appearance:none;touch-action:pan-y;}.ev-byta-matare input:active{cursor:grabbing;}.ev-byta-matare input:focus{outline:0;}" +
    ".ev-byta-matare input::-webkit-slider-runnable-track{height:100%;background:none;}.ev-byta-matare input::-webkit-slider-thumb{-webkit-appearance:none;width:40px;height:100%;border:0;border-radius:99px;background:transparent;}.ev-byta-matare input::-moz-range-track{background:none;}.ev-byta-matare input::-moz-range-thumb{width:40px;height:40px;border:0;border-radius:99px;background:transparent;}.ev-byta-matare input:focus-visible::-webkit-slider-thumb{outline:3px solid #fde68a;}.ev-byta-matare input:focus-visible::-moz-range-thumb{outline:3px solid #fde68a;}" +
    ".ev-byta-snabb{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;margin:8px 0 16px;}.ev-byta-snabb span{font-size:12.5px;color:rgba(215,228,255,.9);}.ev-byta-snabb button{min-height:40px;padding:6px 14px;border-radius:99px;cursor:pointer;font:inherit;font-size:13px;font-weight:700;color:#fff;background:#0a1326;border:1px solid rgba(147,197,253,.4);}.ev-byta-snabb button[aria-pressed='true']{border-color:#fbbf24;background:#5b3a07;}.ev-byta-snabb button:focus-visible{outline:2px solid #fde68a;outline-offset:2px;}" +
    ".ev-byta-tips{margin:0 0 14px;padding:10px 12px;border-radius:10px;font-size:13.5px;line-height:1.5;color:#fdf4ff;background:#4a1d5c;border:1px solid #f0abfc;}@media (prefers-reduced-motion:reduce){.ev-resa-p,.ev-resa-glod,.ev-resa-stjarnor circle{animation:none;}}" +
    ".ev-byta:not(.ev-plats){container-type:inline-size;padding:22px;}.ev-byta:not(.ev-plats) .ev-byta-rubrik{gap:11px;margin-bottom:16px;font-size:21px;line-height:1.25;}.ev-byta:not(.ev-plats) .ev-byta-rubrik i{font-size:24px;}" +
    ".ev-byta-hero{padding:20px;border-radius:16px;background:radial-gradient(130% 150% at 0 0,#17594a,#10274a 62%);}[data-lage='bensin'] .ev-byta-hero{background:radial-gradient(130% 150% at 0 0,#7c3414,#10274a 62%);}.ev-byta:not(.ev-plats) .ev-byta-dom{margin:0 0 4px;padding:0;width:auto;border-radius:0;font-size:14px;font-weight:700;line-height:1.4;text-align:left;color:#a7f3d0;background:none!important;box-shadow:none!important;}.ev-byta:not(.ev-plats)[data-lage='bensin'] .ev-byta-dom{color:#fed7aa;}" +
    ".ev-byta-stort{margin:0 0 18px;font-size:19px;font-weight:600;line-height:1.35;color:#fff;}.ev-byta-stort b{display:block;font-size:44px;font-weight:900;line-height:1.1;letter-spacing:-.02em;font-variant-numeric:tabular-nums;color:#86efac;}.ev-byta-stort b.dyr{color:#fdba74;}.ev-byta-stort{display:flex;flex-direction:column;align-items:flex-start;}" +
    ".ev-byta-rader{display:grid;gap:14px;}.ev-byta-rad{--f:#fb923c;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:5px 12px;align-items:baseline;}.ev-byta-rad.hemma{--f:#4ade80;}.ev-byta-rad.publikt{--f:#38bdf8;}.ev-byta-rad span{font-size:15px;font-weight:700;color:#fff;}.ev-byta-rad>b{font-size:17px;font-weight:800;font-variant-numeric:tabular-nums;color:#fff;}.ev-byta-rad i{grid-column:1/-1;display:block;height:14px;border-radius:99px;overflow:hidden;background:rgba(255,255,255,.1);}.ev-byta-rad u{display:block;height:100%;border-radius:99px;background:var(--f);transition:width .35s ease-out;}.ev-byta-rad small{grid-column:1/-1;font-size:13px;line-height:1.4;color:rgba(225,235,255,.88);}.ev-byta-rad em{font-style:normal;font-weight:700;color:#86efac;}.ev-byta-rad em.dyr{color:#fdba74;}" +
    ".ev-byta-ruta{margin-top:14px;padding:18px;border-radius:16px;background:rgba(255,255,255,.05);}.ev-byta-ruta[hidden]{display:none;}.ev-byta:not(.ev-plats) .ev-byta-dra{margin-top:14px;}.ev-byta:not(.ev-plats) .ev-byta-in{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;}.ev-byta-mer{margin-top:10px;}.ev-byta-mer summary,.ev-byta-fakta summary{display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer;list-style:none;font-size:14px;font-weight:700;line-height:1.35;color:#fde68a;}.ev-byta-mer summary::-webkit-details-marker,.ev-byta-fakta summary::-webkit-details-marker{display:none;}.ev-byta-mer summary::after,.ev-byta-fakta summary::after{content:'';flex:none;width:8px;height:8px;margin:0 4px 4px auto;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg);transition:transform .2s;}.ev-byta-mer[open] summary::after,.ev-byta-fakta [open] summary::after{transform:translateY(4px) rotate(225deg);}.ev-byta-mer summary:focus-visible,.ev-byta-fakta summary:focus-visible{outline:2px solid #fde68a;outline-offset:3px;border-radius:8px;}.ev-byta-mer .ev-byta-in{margin-top:6px;}" +
    ".ev-byta:not(.ev-plats) .ev-byta-premie{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin-top:14px;}.ev-byta:not(.ev-plats) .ev-byta-premie>span{grid-column:1/-1;}" +
    ".ev-byta-pris{margin:0 0 6px;font-size:15px;color:#eaf1ff;}.ev-byta-pris b{font-size:27px;font-weight:800;color:#fff;font-variant-numeric:tabular-nums;}.ev-byta-pris small{display:block;margin-top:2px;font-size:13px;color:rgba(225,235,255,.88);}.ev-byta:not(.ev-plats) .ev-byta-matare{max-width:600px;margin:0 -8px;}.ev-byta:not(.ev-plats) .ev-byta-skala{display:block;width:100%;max-width:none!important;height:auto;}.ev-byta:not(.ev-plats) .ev-byta-matare input{top:0;height:100%;}" +
    ".ev-byta-zoner{display:grid;gap:7px;margin:8px 0 0;padding:0;list-style:none;}.ev-byta-zoner li{--f:#ea580c;position:relative;margin:0;padding-left:21px;font-size:13.5px;line-height:1.4;color:#eaf1ff;}.ev-byta-zoner li.hemma{--f:#22c55e;}.ev-byta-zoner li.publikt{--f:#0ea5e9;}.ev-byta-zoner li::before{content:'';position:absolute;left:0;top:4px;width:11px;height:11px;border-radius:4px;background:var(--f);}.ev-byta-zoner b{white-space:nowrap;color:#fff;}.ev-byta:not(.ev-plats) .ev-byta-snabb{justify-content:flex-start;margin:14px 0 0;}.ev-byta:not(.ev-plats) .ev-byta-snabb span{flex:1 0 100%;}" +
    ".ev-byta-tid{margin-top:26px;}.ev-byta-tid:empty{display:none;}" +
    ".ev-byta:not(.ev-plats) .ev-lad-rutor{margin-bottom:20px;}" +
    ".ev-byta-bilresa{display:block;margin:20px 0 26px;padding:18px;border-radius:16px;text-decoration:none!important;color:#fff!important;background:radial-gradient(120% 140% at 50% 0,#33416f,#141d3a 70%);border:1px solid rgba(253,224,71,.5);transition:border-color .2s;}.ev-byta-bilresa:hover{border-color:#fde047;}.ev-byta-bilresa:focus-visible{outline:3px solid #fde68a;outline-offset:3px;}" +
    ".ev-byta-mot{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:10px;text-align:center;}.ev-byta-mot svg{display:block;width:84px;max-width:100%;height:auto;margin:0 auto 9px;}.ev-byta-mot .el{color:#4ade80;}.ev-byta-mot .bensin{color:#fb923c;}.ev-byta-mot .bensin svg{transform:scaleX(-1);}.ev-byta-mot b{display:block;font-size:15.5px;line-height:1.3;color:#fff;overflow-wrap:anywhere;}.ev-byta-mot small{display:block;margin-top:3px;font-size:12.5px;line-height:1.4;color:rgba(215,228,255,.88);}.ev-byta-mot>i{font-style:normal;font-size:13.5px;font-weight:700;color:rgba(215,228,255,.88);}" +
    ".ev-byta-ga{display:flex;align-items:center;justify-content:center;gap:10px;min-height:48px;box-sizing:border-box;margin-top:16px;padding:10px 16px;border-radius:12px;font-size:16px;font-weight:800;line-height:1.25;color:#231500;background:linear-gradient(120deg,#fde047,#fbbf24);}.ev-byta-ga em{font-style:normal;font-size:20px;line-height:1;transition:transform .2s;}.ev-byta-bilresa:hover .ev-byta-ga em{transform:translateX(4px);}" +
    ".elpromo-wrap{display:none!important;}a.ev-byta-ga{color:#231500!important;text-decoration:none!important;}button.ev-byta-ga{width:100%;border:0;font-family:inherit;cursor:pointer;}.ev-byta-ga:focus-visible{outline:3px solid #fff;outline-offset:3px;}" +
    ".ev-resekostnad{container-type:inline-size;}.ev-resa-form,.ev-resa-ar{margin-top:16px;padding:18px;border-radius:16px;text-align:left;background:rgba(255,255,255,.05);}.ev-resa-form>strong,.ev-resa-ar>strong{display:block;margin-bottom:14px;font-size:17px;color:#fff;}.ev-resa-ar .ev-byta-bilresa{margin:0;}.ev-resa-retur{display:flex;align-items:center;gap:10px;width:fit-content;min-height:44px;margin-top:8px;font-size:14px;color:#eaf1ff;cursor:pointer;}.ev-resa-retur input{width:20px;height:20px;margin:0;accent-color:#fbbf24;}.ev-resa-form .ev-byta-ga{margin-top:6px;}" +
    ".ev-byta-del{display:block;margin-bottom:11px;font-size:17px;color:#fff;}.ev-byta-fakta{display:grid;gap:9px;}.ev-byta-fakta details{padding:4px 16px;border-radius:14px;background:rgba(255,255,255,.05);}.ev-byta-fakta summary{min-height:48px;font-size:15px;color:#fff;}.ev-byta-fakta summary i{font-style:normal;font-size:19px;}.ev-byta-fakta details>div{padding:4px 0 14px;}" +
    ".ev-byta-siffror{display:flex;flex-wrap:wrap;gap:10px 22px;margin-bottom:11px;}.ev-byta-siffror span{font-size:12.5px;line-height:1.35;color:rgba(215,228,255,.88);}.ev-byta-siffror b{display:block;font-size:19px;font-weight:800;color:#fde047;font-variant-numeric:tabular-nums;white-space:nowrap;}.ev-byta-fakta p,.ev-byta-fakta li{margin:0;font-size:13px;line-height:1.55;color:rgba(225,235,255,.92);}.ev-byta-fakta ul{margin:0;padding:0 0 0 17px;list-style:disc;}.ev-byta-fakta li+li{margin-top:5px;}.ev-byta-fakta a{display:inline-block;padding:10px 0 2px;font-size:13.5px;font-weight:700;color:#93c5fd;}.ev-byta:not(.ev-plats) .ev-byta-liten{margin-top:14px;}" +
    "@container (max-width:430px){.ev-byta-hero,.ev-byta-ruta{padding:15px 13px;}.ev-byta-stort{font-size:16.5px;}.ev-byta-stort b{font-size:37px;}.ev-byta:not(.ev-plats) .ev-byta-premie{grid-template-columns:repeat(2,minmax(0,1fr));}.ev-byta:not(.ev-plats) .ev-byta-premie button:first-of-type{grid-column:1/-1;}.ev-byta:not(.ev-plats) .ev-byta-falt{padding:0 9px;gap:4px;}.ev-byta-siffror{gap:10px 14px;}.ev-byta-siffror b{font-size:17px;}.ev-byta-snabb{gap:6px;}.ev-byta-snabb button{padding:6px 10px;font-size:12.5px;}.ev-resa text{font-size:16px;}.ev-byta-mot svg{width:64px;}.ev-byta-mot b{font-size:14px;}}@media (max-width:640px){.ev-byta:not(.ev-plats){padding:16px 13px;}.ev-byta:not(.ev-plats) .ev-byta-rubrik{font-size:19px;}}@media (prefers-reduced-motion:reduce){.ev-byta-bilresa,.ev-byta-ga em,.ev-byta-rad u{transition:none;}}" +
    ".ev-byta-not{margin:13px 0 0;font-size:13px;line-height:1.55;color:rgba(220,232,255,.92);}.ev-byta-not a{color:#93c5fd;}.ev-byta-liten{margin-top:8px;font-size:12px;color:rgba(205,222,255,.78);}" +
    ".ev-plats-val{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:12px;}.ev-plats-val button{display:flex;flex-direction:column;align-items:center;gap:4px;padding:12px 6px;border-radius:13px;cursor:pointer;font:inherit;font-size:14px;font-weight:700;color:#fff;background:linear-gradient(180deg,#1a2b50,#0f1b36);border:1px solid rgba(147,197,253,.3);box-shadow:0 4px 0 #070e1e;}" +
    ".ev-plats-val i{font-style:normal;font-size:28px;line-height:1.1;}.ev-plats-val button[aria-pressed='true']{transform:translateY(3px);box-shadow:0 1px 0 #070e1e,0 0 18px rgba(34,197,94,.35);border-color:#4ade80;background:linear-gradient(180deg,#14532d,#0d3a20);}.ev-plats-val button:focus-visible{outline:2px solid #fde68a;outline-offset:2px;}" +
    ".ev-plats-falt{margin:14px 0 0;padding:12px;border-radius:12px;background:rgba(255,255,255,.045);}.ev-plats-falt[hidden]{display:none;}.ev-plats-falt>strong{display:block;margin-bottom:9px;font-size:14px;color:#fff;}.ev-plats .ev-byta-in{grid-template-columns:repeat(auto-fit,minmax(125px,1fr));}.ev-plats-svar{margin:10px 0 0;font-size:13.5px;line-height:1.55;color:#eaf1ff;}.ev-plats-svar b{color:#86efac;}" +
    ".ev-plats-matare{display:flex;height:16px;margin:16px 0 6px;border-radius:99px;overflow:hidden;background:rgba(255,255,255,.1);}.ev-plats-matare i{display:block;height:100%;}.ev-plats .ev-lad-rutor{margin-top:14px;}@media (max-width:640px){.ev-plats .ev-byta-in{grid-template-columns:1fr 1fr;gap:10px;}.ev-plats .ev-lad-rutor{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}.ev-plats .ev-byta-falt{gap:5px;padding:0 9px;}.ev-plats .ev-byta-falt em{font-size:11px;}}" +
    ".ev-tscen{display:block;width:100%;max-width:400px;height:auto;margin:auto auto 0;padding-top:6px;}.ev-tscen{fill:#fff;}.ev-tscen text{font-weight:800;font-variant-numeric:tabular-nums;}.ev-tscen .l{font-size:10.5px;font-weight:600;fill:#d7e4ff;}" +
    ".ev-lad-tips>div>span:not(.ev-st){font-size:12.5px;line-height:1.5;color:rgba(225,235,255,.88);}.ev-lad-tips .ev-st{margin-top:auto;}" +
    ".ev-lad-om{display:grid;gap:8px;}.ev-lad-om>*{display:flex;gap:10px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.05);font-size:12.5px;line-height:1.5;color:rgba(225,235,255,.9);text-decoration:none;}" +
    ".ev-lad-om i{font-style:normal;font-size:17px;}.ev-lad-om strong{color:#fff;}.ev-lad-om small{color:rgba(190,210,245,.75);}" +
    ".ev-lad-om a:hover,.ev-lad-om a:focus-visible{background:rgba(251,191,36,.14);color:#fde68a;outline:none;}" +
    "@media (max-width:640px){.ev-lad,.ev-vid-vagg .ev-elpris-remsa,.ev-route-panel{padding:13px 11px;}.ev-lad-scen{grid-template-columns:1fr;padding:10px;}.ev-lad-fakta{grid-template-columns:1fr 1fr;gap:8px;}"
      + ".ev-lad-fakta>div{padding:9px 10px;}.ev-lad-fakta strong{font-size:20px;}.ev-lad-satt button{grid-template-columns:24px 1fr auto auto;gap:4px 9px;padding:9px 10px;}"
      + ".ev-lad-stapel{grid-column:1/-1;grid-row:2;height:7px;}.ev-lad-rutor{grid-template-columns:repeat(3,1fr);}.ev-lad-rutor strong{font-size:18px;}}" +
    "@media (prefers-reduced-motion:reduce){.ev-lad-strale,.ev-lad-strom,#ev-lad-fyll{animation:none;}}" +
    ".ev-calc-reglage{display:grid;grid-template-columns:1fr 1fr;gap:14px 22px;margin-bottom:14px;}" +
    "@media (max-width:520px){.ev-calc-reglage{grid-template-columns:1fr;}}" +
    // 11,5 px i 65 % opacitet var laseligt pa den morka bottnen men inte pa den ljusa,
    // och en etikett man kisar mot ar en etikett for lite.
    ".ev-calc-etikett{font-size:12.5px;color:rgba(205,222,255,.85);margin-bottom:8px;}" +
    // Procenttalet är det man läser av — stort, ljust och i siffrornas egen färg.
    ".ev-calc-etikett b{font-size:17px;font-weight:800;color:#fff;}" +

    // Reglagen: webbläsarens grundutseende är en vit stapel som lyser i en mörk app. Både
    // -webkit- och -moz-vägen behövs; de delar ingen enda selektor.
    ".ev-calc-slider{-webkit-appearance:none;appearance:none;width:100%;height:6px;border-radius:99px;"
      + "background:rgba(59,130,246,.16);outline:none;cursor:pointer;}" +
    ".ev-calc-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:17px;height:17px;"
      + "border-radius:50%;background:#3b82f6;border:2.5px solid #0d1526;"
      + "box-shadow:0 0 0 1px rgba(59,130,246,.5),0 2px 6px rgba(0,0,0,.5);transition:transform .12s;}" +
    ".ev-calc-slider::-webkit-slider-thumb:hover{transform:scale(1.15);}" +
    ".ev-calc-slider::-moz-range-thumb{width:17px;height:17px;border-radius:50%;background:#3b82f6;"
      + "border:2.5px solid #0d1526;box-shadow:0 0 0 1px rgba(59,130,246,.5);}" +
    ".ev-calc-slider::-moz-range-track{height:6px;border-radius:99px;background:rgba(59,130,246,.16);}" +
    ".ev-calc-slider:focus-visible{box-shadow:0 0 0 3px rgba(59,130,246,.25);}" +

    // Svaret är kortets ankare och får en ton av accenten i stället för grå genomskinlighet.
    ".ev-calc-svar{background:linear-gradient(135deg,rgba(59,130,246,.13),rgba(59,130,246,.05));"
      + "border:1px solid rgba(59,130,246,.28);border-radius:11px;padding:12px 15px;}" +
    ".ev-calc-kalla{font-size:11px;color:rgba(170,196,240,.6);margin-top:10px;line-height:1.45;}" +

    // Elprisremsan under kalkylatorn: tre rutor (spot just nu, hemma, publik närmast) i var
    // sin färg, så att de tre priserna går att jämföra med en blick.
    // Ramen är en tunn bärnstensglöd som tonar mot blått: elpriset är remsans ämne, men den ska
    // fortfarande se ut att höra till kalkylatorn ovanför.
    ".ev-elpris-remsa{position:relative;margin-top:12px;border-radius:14px;padding:14px 16px 12px;"
      + "background:radial-gradient(120% 140% at 0% 0%,rgba(251,191,36,.10),transparent 55%),"
      + "linear-gradient(135deg,#111c31,#0a1422);"
      + "border:1px solid rgba(251,191,36,.28);"
      + "box-shadow:0 0 0 1px rgba(59,130,246,.06),0 8px 24px -12px rgba(251,191,36,.35),"
      + "inset 0 1px 0 rgba(255,255,255,.05);}" +
    ".ev-elpris-topp{display:flex;align-items:center;justify-content:space-between;gap:12px;"
      + "flex-wrap:wrap;margin-bottom:12px;}" +
    ".ev-elpris-huvud{display:flex;align-items:center;gap:10px;min-width:0;}" +
    ".ev-elpris-ikon{flex:none;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;"
      + "font-size:17px;background:linear-gradient(135deg,#fbbf24,#f59e0b);"
      + "box-shadow:0 0 14px rgba(251,191,36,.45);}" +
    ".ev-elpris-rubrik{font-size:13.5px;font-weight:800;color:#fde68a;letter-spacing:.01em;}" +
    ".ev-elpris-plats{font-size:11px;color:rgba(205,222,255,.62);margin-top:1px;}" +
    ".ev-elpris-plats b{color:#fcd34d;font-weight:800;}" +
    // Zonväljaren som en segmenterad kontroll, inte fyra lösa knappar.
    ".ev-elpris-zoner{display:inline-flex;padding:3px;gap:2px;border-radius:99px;"
      + "background:rgba(0,0,0,.28);border:1px solid rgba(251,191,36,.18);}" +
    ".ev-elpris-zon{font:inherit;font-size:11px;font-weight:700;padding:4px 10px;border-radius:99px;"
      + "cursor:pointer;background:none;border:0;color:rgba(253,230,170,.6);"
      + "transition:background .15s,color .15s;}" +
    ".ev-elpris-zon:hover{color:#fde68a;background:rgba(251,191,36,.10);}" +
    ".ev-elpris-zon.aktiv{background:linear-gradient(135deg,#fbbf24,#f59e0b);color:#1a1305;"
      + "box-shadow:0 2px 8px rgba(251,191,36,.35);}" +
    ".ev-elpris-rutor{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:8px;}" +
    "@media (max-width:560px){.ev-elpris-rutor{grid-template-columns:1fr;}}" +
    // Varje ruta tonas i sin egen färg uppifrån, så färgen bär betydelsen även utan etiketten.
    ".ev-elpris-ruta{position:relative;border-radius:13px;padding:13px 14px 14px;box-shadow:0 7px 0 #060d1d,0 16px 24px rgba(0,0,0,.35);"
      + "background:linear-gradient(165deg,color-mix(in srgb,var(--ton) 20%,#12203c),#0c162b 70%);"
      + "border:1px solid color-mix(in srgb,var(--ton) 26%,transparent);}" +
    ".ev-elpris-ruta::before{content:'';position:absolute;left:12px;right:12px;top:0;height:2px;"
      + "background:linear-gradient(90deg,var(--ton),transparent);}" +
    ".ev-elpris-etikett{font-size:11px;font-weight:600;color:rgba(215,228,255,.78);margin-bottom:4px;}" +
    ".ev-elpris-varde{font-size:1.7rem;text-shadow:0 2px 0 #060d1d,0 5px 12px rgba(0,0,0,.5);font-weight:800;color:var(--ton);line-height:1.15;"
      + "font-variant-numeric:tabular-nums;letter-spacing:-.01em;}" +
    ".ev-elpris-varde small{font-size:11px;font-weight:600;color:rgba(205,222,255,.6);letter-spacing:0;}" +
    ".ev-elpris-not{font-size:11px;color:rgba(190,210,245,.72);margin-top:4px;line-height:1.45;}" +
    ".ev-elpris-not strong{color:#e6efff;}" +
    ".ev-elpris-eget{margin-top:8px;font-size:11px;color:rgba(190,210,245,.75);display:flex;"
      + "align-items:center;gap:6px;flex-wrap:wrap;}" +
    ".ev-elpris-eget label{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;}" +
    ".ev-elpris-eget label{font-size:11.5px!important;font-weight:500!important;margin:0!important;color:inherit!important;}.ev-elpris-eget input{box-sizing:border-box!important;width:74px!important;height:28px!important;min-height:0!important;margin:0!important;font:inherit;font-size:12px!important;padding:3px 7px!important;border-radius:6px;"
      + "background:rgba(0,0,0,.25);border:1px solid rgba(134,239,172,.35);color:#fff;}" +
    ".ev-elpris-eget input:focus{outline:none;border-color:#86efac;}" +
    ".ev-elpris-eget button{font:inherit;font-size:11px;padding:2px 7px;border-radius:6px;cursor:pointer;"
      + "background:none;border:1px solid rgba(134,239,172,.35);color:#86efac;}" +
    ".ev-elpris-kalla{font-size:10.5px;color:rgba(170,196,240,.5);margin-top:9px;line-height:1.45;}" +
    ".ev-elpris-kalla a{color:rgba(170,196,240,.75);}" +
    // Videoväggen: lutningen sitter på .ev-vid (sätts av skriptet) och hovringen på .ev-vid-kort.
    // Varje kort har sitt eget perspektiv i stället för en delad 3D-rymd: då gäller z-index, så det
    // utpekade kortet hamnar överst. Pekaren träffar bara .ev-vid, som står still när kortet växer.
    ".ev-vid-vagg{margin-bottom:12px;}" +
    ".ev-vid-ingress{font-size:12.5px;color:rgba(205,222,255,.72);margin:2px 2px 10px;}" +
    ".ev-vid-filter{display:flex;gap:6px;overflow-x:auto;padding:2px 2px 10px;scrollbar-width:thin;scrollbar-color:rgba(147,197,253,.3) transparent;}" +
    ".ev-vid-val{flex:none;font:inherit;font-size:12px;font-weight:600;padding:6px 11px;border-radius:999px;cursor:pointer;"
      + "background:rgba(59,130,246,.08);border:1px solid rgba(147,197,253,.22);color:#bfdbfe;transition:background .2s,border-color .2s;}" +
    ".ev-vid-val span{opacity:.6;font-weight:500;font-variant-numeric:tabular-nums;}" +
    ".ev-vid-val:hover{background:rgba(59,130,246,.18);}" +
    ".ev-vid-val[aria-pressed='true']{background:#fbbf24;border-color:#fbbf24;color:#1c1400;}" +
    ".ev-vid-val:focus-visible,.ev-vid-scen:focus-visible{outline:2px solid #fbbf24;outline-offset:2px;}" +
    ".ev-vid-scen{position:relative;height:min(660px,76vh);overflow-y:auto;overflow-x:hidden;border-radius:14px;"
      + "background:radial-gradient(120% 70% at 50% 50%,rgba(37,99,235,.20),rgba(5,10,25,.55) 75%);border:1px solid rgba(147,197,253,.14);"
      + "scrollbar-width:thin;scrollbar-color:rgba(147,197,253,.35) transparent;}" +
    ".ev-vid-grid{position:relative;display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));grid-auto-flow:dense;"
      + "gap:22px 16px;padding:24px 20px 30px;}" +
    ".ev-vid-rullar .ev-vid-grid{pointer-events:none;}" +
    ".ev-vid{display:block;text-decoration:none;color:inherit;position:relative;min-width:0;}" +
    ".ev-vid[hidden]{display:none;}" +
    ".ev-vid-bred{grid-column:span 2;}" +
    ".ev-vid-kort{position:relative;display:flex;flex-direction:column;height:100%;box-sizing:border-box;border-radius:12px;background:#101a33;"
      + "border:1px solid rgba(147,197,253,.16);box-shadow:0 7px 0 color-mix(in srgb,var(--ton,#3b82f6) 14%,#050a17),0 8px 0 rgba(255,255,255,.06),0 18px 24px rgba(0,0,0,.45);pointer-events:none;transform-style:preserve-3d;transition:transform .16s ease-out,opacity .14s;}" +
    // Guldskenet runt kortet ligger färdigritat och tonas in: att animera en skugga ritar om den varje bildruta.
    ".ev-vid::before{content:'';position:absolute;inset:0;border-radius:13px;pointer-events:none;opacity:0;transition:opacity .14s,transform .14s ease-out;"
      + "box-shadow:0 0 0 3px #fbbf24,0 0 26px 6px rgba(251,191,36,.6),0 18px 36px rgba(0,0,0,.65);}" +
    // Skimret och ljuset från pekaren. Bakgrunden rör sig, så att lagren i kortet slipper klippas.
    ".ev-vid-kort::after{content:'';position:absolute;inset:0;border-radius:inherit;opacity:0;pointer-events:none;background:radial-gradient(240px circle at var(--gx,50%) var(--gy,0%),rgba(255,255,255,.26),transparent 70%),"
      + "linear-gradient(105deg,transparent 38%,rgba(251,191,36,.24) 45%,rgba(255,244,200,.5) 50%,rgba(251,191,36,.24) 55%,transparent 62%) 130% 0/300% 100% no-repeat;}" +
    "@keyframes ev-vid-skimmer{0%{background-position:0 0,130% 0}55%,100%{background-position:0 0,-30% 0}}" +
    // I vila gungar korten svagt, vart och ett i sin egen takt. Pekar man på väggen stannar de.
    "@keyframes ev-svaj{from{transform:perspective(900px) rotateY(-5deg) rotateX(2deg) translateY(3px)}to{transform:perspective(900px) rotateY(5deg) rotateX(-2.5deg) translateY(-4px)}}" +
    ".ev-svajar>.ev-vid-kort{animation:ev-svaj 4.6s ease-in-out -1s infinite alternate;}.ev-svajar:nth-child(3n+1)>.ev-vid-kort{animation-duration:5.4s;animation-delay:-3.1s;}.ev-svajar:nth-child(3n+2)>.ev-vid-kort{animation-duration:6.2s;animation-delay:-4.6s;}" +
    ".ev-svajar.ev-hel>.ev-vid-kort{animation:none;}" +
    ".ev-vid-grid:hover .ev-vid-kort,.ev-vid-rullar .ev-vid-kort{animation-play-state:paused;}" +
    // Korten flyger in ur djupet. Egna egenskaper, för transform sätts av skriptet.
    "@keyframes ev-flyg{from{opacity:0;scale:.35;translate:0 90px;rotate:y -75deg}60%{opacity:1}to{opacity:1;scale:1;translate:0 0;rotate:y 0deg}}" +
    ".ev-flyger:not(.ev-hubb-rubrik){animation:ev-flyg .75s cubic-bezier(.2,1.25,.4,1) var(--vanta,0ms) backwards;}" +
    "@media (prefers-reduced-motion:reduce){.ev-svajar>.ev-vid-kort,.ev-flyger:not(.ev-hubb-rubrik){animation:none;}}" +
    ".ev-vid:hover,.ev-vid:focus-visible{z-index:3;outline:none;}" +
    ".ev-vid:hover::before,.ev-vid:focus-visible::before{opacity:1;transform:scale(1.07);}" +
    ".ev-vid:hover .ev-vid-kort,.ev-vid:focus-visible .ev-vid-kort{animation:none;transform:perspective(800px) rotateX(var(--lx,0deg)) rotateY(var(--ly,0deg)) scale(1.07);border-color:#fde68a;background:#1d1a10;}" +
    ".ev-vid:hover .ev-vid-kort::after,.ev-vid:focus-visible .ev-vid-kort::after{opacity:1;animation:ev-vid-skimmer 1.6s ease-in-out infinite;}" +
    ".ev-vid:hover .ev-vid-titel,.ev-vid:focus-visible .ev-vid-titel{color:#fcd34d;}" +
    // Lagren i kortet lyfter olika mycket mot läsaren.
    ".ev-vid-info,.ev-nyh-topp{transform-style:preserve-3d;}.ev-nyh-ikon,.ev-tips-tal,.ev-vid-titel,.ev-vid-bild,.ev-vid-info .ev-p3{transition:transform .2s ease-out;}" +
    ".ev-vid:hover .ev-nyh-ikon{transform:translateZ(20px) scale(1.12);}.ev-vid:hover .ev-tips-tal{transform:translateZ(20px);}.ev-vid:hover .ev-vid-titel{transform:translateZ(14px);}.ev-vid:hover .ev-vid-bild{transform:translateZ(16px);}.ev-vid:hover .ev-p3{transform:translateZ(20px);}" +
    ".ev-vid:hover .ev-pelare{transform:rotateX(-13deg) rotateY(24deg);}" +
    ".ev-vid:hover .ev-vid-bild img,.ev-vid:focus-visible .ev-vid-bild img{transform:scale(1.06);}" +
    // De andra korten tonas ned, så att det inte råder någon tvekan om vilket man är på.
    "@media (hover:hover){.ev-vid-grid:hover .ev-vid:not(:hover) .ev-vid-kort{opacity:.5;}}" +
    ".ev-vid-bild{position:relative;display:block;aspect-ratio:16/9;background:#0a1124;overflow:hidden;border-radius:11px 11px 0 0;}" +
    ".ev-vid-bild img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .2s ease-out;}" +
    ".ev-vid-play{position:absolute;inset:0;margin:auto;width:46px;height:46px;border-radius:50%;display:grid;place-items:center;padding-left:3px;box-sizing:border-box;"
      + "font-size:17px;color:#1c1400;background:#fbbf24;opacity:0;transform:scale(.6);transition:opacity .14s,transform .14s ease-out;}" +
    ".ev-vid:hover .ev-vid-play,.ev-vid:focus-visible .ev-vid-play{opacity:1;transform:none;}" +
    ".ev-vid-marke{position:absolute;left:7px;top:7px;font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:5px;background:#fbbf24;color:#1c1400;}" +
    ".ev-vid-info{display:flex;flex-direction:column;gap:5px;flex:1;padding:9px 10px 10px;}" +
    ".ev-vid-titel{font-size:12.5px;line-height:1.35;font-weight:650;color:#eef4ff;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;overflow-wrap:anywhere;}" +
    ".ev-vid-text{font-size:12px;line-height:1.5;color:rgba(215,228,255,.82);}" +
    ".ev-vid-meta{margin-top:auto;font-size:11px;color:rgba(170,196,240,.75);}" +
    // Nyheterna och tipsen har ingen bild: ämnets färg (--ton) och ikon bär översikten i stället.
    ".ev-hel{grid-column:1/-1;}" +
    "#ev-nyhetsvagg .ev-vid-scen,#ev-tipsvagg .ev-vid-scen{height:min(600px,72vh);}" +
    "#ev-nyhetsvagg .ev-vid-grid,#ev-tipsvagg .ev-vid-grid{grid-template-columns:repeat(auto-fill,minmax(188px,1fr));}" +
    ".ev-vid-ingress strong{color:#fcd34d;}" +
    "button.ev-vid{font:inherit;text-align:left;background:none;border:0;padding:0;cursor:pointer;}" +
    ".ev-nyh .ev-vid-kort,.ev-tips .ev-vid-kort{border-top:3px solid var(--ton);}" +
    ".ev-nyh-topp{display:flex;align-items:center;gap:8px;padding:9px 11px 8px;border-radius:10px 10px 0 0;background:linear-gradient(100deg,color-mix(in srgb,var(--ton) 24%,transparent),transparent 85%);}" +
    ".ev-nyh-ikon{font-size:19px;line-height:1;}" +
    ".ev-nyh-amne{font-size:11.5px;font-weight:700;color:color-mix(in srgb,var(--ton) 65%,#fff);}" +
    ".ev-nyh-ny{margin-left:auto;font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:5px;background:#fbbf24;color:#1c1400;white-space:nowrap;}" +
    ".ev-nyh .ev-vid-titel{font-size:13.5px;line-height:1.4;-webkit-line-clamp:5;}" +
    ".ev-topp .ev-vid-kort{background:linear-gradient(120deg,#1d2440,#101a33 60%);}" +
    ".ev-topp-rubrik{font-size:14px;font-weight:700;color:#fcd34d;}" +
    ".ev-topp-lista{display:grid;grid-template-columns:repeat(auto-fit,minmax(128px,1fr));gap:8px;margin:4px 0;}" +
    ".ev-topp-bil{display:flex;align-items:center;gap:9px;padding:8px 10px;border-radius:9px;background:rgba(255,255,255,.05);min-width:0;}" +
    ".ev-topp-bil strong{display:block;font-size:13.5px;color:#fff;}.ev-topp-bil small{display:block;font-size:11px;color:rgba(190,210,245,.75);}" +
    ".ev-topp-bil b{margin-left:auto;font-size:13px;color:#fcd34d;font-variant-numeric:tabular-nums;}" +
    ".ev-topp-plats{flex:none;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:700;background:rgba(147,197,253,.16);color:#dbeafe;}" +
    ".ev-topp-bil:first-child .ev-topp-plats{background:#fbbf24;color:#1c1400;}" +
    ".ev-tips-tal{font-size:23px;line-height:1.15;font-weight:750;letter-spacing:-.02em;color:color-mix(in srgb,var(--ton) 75%,#fff);font-variant-numeric:tabular-nums;}" +
    ".ev-tips-text{font-size:12.5px;line-height:1.5;color:rgba(225,235,255,.88);overflow-wrap:anywhere;}" +
    ".ev-tips-text strong{color:#fff;}" +
    ".ev-tips[aria-expanded='false'] .ev-tips-text{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden;}" +
    ".ev-tips[aria-expanded='true']{grid-column:span 2;}" +
    ".ev-tips .ev-vid-meta{display:flex;justify-content:space-between;gap:8px;}" +
    ".ev-tips-mer{flex:none;font-weight:700;color:#fcd34d;}.ev-tips-mer::after{content:'Läs mer';}" +
    ".ev-tips[aria-expanded='true'] .ev-tips-mer::after{content:'Visa mindre';}" +
    // Bildguiden kW mot kWh. Bara transform och streckförskjutning rör sig.
    ".ev-kw-par{display:grid;grid-template-columns:1fr 1fr;gap:10px;}" +
    ".ev-kw-del{display:flex;align-items:center;gap:13px;padding:11px 13px;border-radius:10px;background:rgba(255,255,255,.045);}" +
    ".ev-kw-del svg{flex:none;width:112px;height:auto;}" +
    ".ev-kw-del b{display:block;font-size:13.5px;color:#fff;margin:1px 0 3px;}.ev-kw-del small{display:block;font-size:12px;line-height:1.45;color:rgba(215,228,255,.82);}" +
    ".ev-kw-enhet{display:block;font-size:25px;line-height:1.1;font-weight:800;}" +
    ".ev-kw-formel{font-size:13px;color:rgba(225,235,255,.9);margin-top:5px;}.ev-kw-formel b{font-size:15px;}" +
    ".ev-kw-rader{display:grid;gap:6px;}" +
    ".ev-kw-rad{display:grid;grid-template-columns:104px 56px 1fr 62px;align-items:center;gap:9px;font-size:12.5px;color:rgba(215,228,255,.88);}" +
    ".ev-kw-rad b{color:#7dd3fc;text-align:right;white-space:nowrap;}.ev-kw-rad strong{color:#fff;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;}" +
    ".ev-kw-stapel{height:10px;border-radius:99px;background:rgba(255,255,255,.08);overflow:hidden;}" +
    ".ev-kw-stapel i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#16a34a,#86efac);transform-origin:left;animation:ev-kw-fyll linear infinite;}" +
    ".ev-kw-fyll{transform-box:fill-box;transform-origin:left;animation:ev-kw-fyll 5s linear infinite;}" +
    ".ev-kw-flode{animation:ev-kw-flode .7s linear infinite;}" +
    "@keyframes ev-kw-fyll{from{transform:scaleX(.06)}to{transform:scaleX(1)}}" +
    "@keyframes ev-kw-flode{to{stroke-dashoffset:-14}}" +
    "@media (max-width:640px){.ev-kw-par{grid-template-columns:1fr;}.ev-kw-del svg{width:84px;}.ev-kw-rad{grid-template-columns:92px 50px 1fr 52px;gap:6px;font-size:12px;}}" +
    "@media (prefers-reduced-motion:reduce){.ev-kw-stapel i,.ev-kw-fyll,.ev-kw-flode{animation:none;}}" +
    // Bästa elbilarna.
    // Korten får inte flyttas upp för att fylla luckor: då hamnar de under fel rubrik.
    "#ev-bastavagg .ev-vid-grid,#ev-tipsvagg .ev-vid-grid{grid-auto-flow:row;}.ev-hubb-rubrik{transform:none!important;}" +
    "#ev-bastavagg .ev-vid-grid{grid-template-columns:repeat(auto-fill,minmax(225px,1fr));}" +
    ".ev-bb .ev-vid-text{-webkit-line-clamp:none;display:block;}" +
    ".ev-bb-topp{display:flex;align-items:baseline;justify-content:space-between;gap:8px;}.ev-bb-topp strong{font-size:16px;color:#fff;line-height:1.2;}" +
    ".ev-bb-betyg{flex:none;font-weight:700;font-size:15px;color:#fcd34d;}.ev-bb-betyg small{font-weight:500;font-size:11px;color:rgba(252,211,77,.7);}" +
    ".ev-bb-marken{display:flex;flex-wrap:wrap;gap:5px;}.ev-bb-marken em{font-style:normal;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;color:#1c1400;background:var(--ton);}" +
    ".ev-bb-siffror{display:grid;gap:7px;margin-top:auto;padding-top:6px;}" +
    ".ev-bb-rad{display:grid;grid-template-columns:1fr auto;gap:2px 8px;font-size:12px;color:rgba(205,222,255,.78);}.ev-bb-rad b{color:#fff;font-variant-numeric:tabular-nums;}" +
    ".ev-bb-rad i{grid-column:1/-1;height:5px;border-radius:3px;background:linear-gradient(90deg,var(--ton) var(--w),rgba(148,163,184,.18) var(--w));}" +
    ".ev-bb-fot{display:flex;align-items:center;gap:8px;}.ev-bb-fot a{color:#93c5fd;font-size:12.5px;text-decoration:underline;text-underline-offset:2px;}" +
    ".ev-bb-fot button{margin-left:auto;font:inherit;font-size:12px;font-weight:600;padding:6px 11px;border-radius:8px;cursor:pointer;color:#1c1400;background:#fbbf24;border:0;}.ev-bb-fot button:hover,.ev-bb-fot button:focus-visible{background:#fde68a;outline:2px solid #fff;}" +
    "@media (max-width:480px){#ev-bastavagg .ev-vid-grid{grid-template-columns:1fr;}}" +
    // Ämneskartan som ett solsystem, och rubrikerna i väggen under den.
    ".ev-karta{position:relative;height:430px;margin-bottom:18px;border-radius:16px;overflow:hidden;touch-action:pan-y;user-select:none;-webkit-user-select:none;cursor:grab;border:1px solid rgba(147,197,253,.2);"
      + "background:radial-gradient(42% 55% at 14% 22%,rgba(168,85,247,.34),transparent 72%),radial-gradient(46% 60% at 88% 74%,rgba(14,165,233,.3),transparent 72%),"
      + "radial-gradient(36% 46% at 78% 12%,rgba(236,72,153,.2),transparent 72%),radial-gradient(30% 38% at 50% 43%,rgba(251,191,36,.24),transparent 75%),linear-gradient(180deg,#05060f,#0a0d22 60%,#05060f);"
      + "box-shadow:0 9px 0 #04060e,0 10px 0 rgba(147,197,253,.16),0 24px 40px rgba(0,0,0,.5),inset 0 0 70px rgba(0,0,0,.6);}" +
    ".ev-karta-min{border-color:rgba(74,222,128,.35);background:radial-gradient(44% 58% at 12% 24%,rgba(16,185,129,.32),transparent 72%),radial-gradient(46% 60% at 88% 76%,rgba(56,189,248,.32),transparent 72%),"
      + "radial-gradient(30% 38% at 50% 43%,rgba(251,191,36,.24),transparent 75%),linear-gradient(180deg,#030a10,#06182a 60%,#030a10);}" +
    ".ev-system{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:2px 0 14px;}" +
    ".ev-system button{display:flex;align-items:center;gap:11px;min-width:0;padding:11px 14px;font:inherit;text-align:left;color:#e6eeff;cursor:pointer;border-radius:13px;background:linear-gradient(180deg,#1b2b4c,#13203b);border:1px solid rgba(147,197,253,.22);box-shadow:0 5px 0 #070e1e;transition:transform .12s,box-shadow .12s;}" +
    ".ev-system button>span{min-width:0;}.ev-system i{font-style:normal;font-size:24px;line-height:1;}.ev-system strong{display:block;font-size:15px;line-height:1.25;color:#fff;}.ev-system small{display:block;font-size:12px;line-height:1.35;color:rgba(205,222,255,.82);}" +
    ".ev-system button>i{flex:none;display:grid;place-items:center;width:42px;height:42px;font-size:21px;border-radius:50%;background:radial-gradient(circle at 34% 27%,#a9c6f5,#3f63a8 40%,#13203b 82%);box-shadow:0 0 14px rgba(96,165,250,.35),inset -4px -5px 9px rgba(0,0,0,.45);}" +
    ".ev-system button[aria-pressed='true']>i{background:radial-gradient(circle at 34% 27%,#fff7d6,#fbbf24 40%,#92400e 88%);box-shadow:0 0 18px rgba(251,191,36,.55),inset -4px -5px 9px rgba(120,53,15,.5);}" +
    ".ev-system button[data-hubb='Min elbil'][aria-pressed='true']>i{background:radial-gradient(circle at 34% 27%,#dcfce7,#22c55e 42%,#14532d 88%);box-shadow:0 0 18px rgba(34,197,94,.55),inset -4px -5px 9px rgba(5,46,22,.5);}" +
    ".ev-system button:hover{border-color:#fde68a;}.ev-system button:focus-visible{outline:2px solid #fde68a;outline-offset:2px;}" +
    ".ev-system button[aria-pressed='true']{transform:translateY(4px);box-shadow:0 1px 0 #070e1e,0 0 20px rgba(251,191,36,.28);border-color:#fbbf24;background:linear-gradient(180deg,#5b3d0a,#2c1f0a);}" +
    ".ev-system button[data-hubb='Min elbil'][aria-pressed='true']{border-color:#4ade80;background:linear-gradient(180deg,#14532d,#0b2f1b);box-shadow:0 1px 0 #070e1e,0 0 20px rgba(34,197,94,.35);}" +
    ".ev-min-kort{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px;margin-bottom:6px;}" +
    ".ev-min-kort button{display:flex;flex-direction:column;gap:5px;min-width:0;padding:13px;font:inherit;text-align:left;color:#e6eeff;cursor:pointer;border-radius:13px;background:linear-gradient(165deg,color-mix(in srgb,var(--ton) 22%,#12203c),#0c162b 70%);"
      + "border:1px solid color-mix(in srgb,var(--ton) 42%,transparent);box-shadow:0 6px 0 #060d1d;transition:transform .14s,box-shadow .14s;}" +
    ".ev-min-kort button:hover,.ev-min-kort button:focus-visible{transform:translateY(-3px);box-shadow:0 9px 0 #060d1d,0 0 22px color-mix(in srgb,var(--ton) 40%,transparent);outline:none;border-color:var(--ton);}" +
    ".ev-min-kort span{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:650;}.ev-min-kort i{font-style:normal;font-size:19px;}.ev-min-kort strong{font-size:21px;line-height:1.15;color:color-mix(in srgb,var(--ton) 70%,#fff);font-variant-numeric:tabular-nums;}.ev-min-kort small{font-size:11.5px;line-height:1.4;color:rgba(215,228,255,.82);}" +
    ".ev-mer-om{display:block;width:100%;box-sizing:border-box;margin-top:18px;padding:11px 14px;font:inherit;font-size:13px;font-weight:600;color:#fcd34d;cursor:pointer;border-radius:11px;background:rgba(251,191,36,.08);border:1px solid rgba(251,191,36,.35);}.ev-mer-om:hover,.ev-mer-om:focus-visible{background:#fbbf24;color:#1c1400;outline:none;}" +
    "#ev-rv .ev-calc-reglage{grid-template-columns:1fr;}#ev-rv-svar strong{white-space:nowrap;}.ev-rv-scen{grid-template-columns:1fr;background:radial-gradient(70% 90% at 50% 20%,rgba(56,189,248,.22),transparent 70%),rgba(4,9,22,.6);}" +
    ".ev-rv-vader{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-bottom:16px;}.ev-rv-vader i{font-style:normal;}" +
    ".ev-rv-vader button{padding:10px 6px;font:inherit;font-size:13px;font-weight:600;color:#e6eeff;cursor:pointer;border-radius:11px;background:linear-gradient(180deg,#1b2b4c,#13203b);border:1px solid rgba(147,197,253,.2);box-shadow:0 4px 0 #070e1e;}.ev-rv-vader button:focus-visible{outline:2px solid #fde68a;outline-offset:2px;}" +
    ".ev-rv-vader button[aria-pressed='true']{transform:translateY(3px);box-shadow:0 1px 0 #070e1e,0 0 18px rgba(56,189,248,.35);border-color:#38bdf8;background:linear-gradient(180deg,#0c4a6e,#082f49);}" +
    "@media (max-width:640px){#ev-rv-svar .ev-lad-rutor{grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;}#ev-rv-svar strong{font-size:min(16px,3.6vw);}.ev-rv-vader button{font-size:12px;}.ev-min-kort{grid-template-columns:1fr 1fr;gap:10px;}.ev-min-kort button:last-child{grid-column:1/-1;}.ev-min-kort button{padding:11px;}.ev-min-kort strong{font-size:18px;}.ev-system{gap:9px;}.ev-system button{padding:9px 10px;gap:8px;}.ev-system strong{font-size:13.5px;}.ev-system small{font-size:11px;}.ev-system button>i{width:32px;height:32px;font-size:16px;}}" +
    ".ev-karta:active{cursor:grabbing;}.ev-karta canvas{position:absolute;inset:0;width:100%;height:100%;}" +
    ".ev-nod{position:absolute;left:0;top:0;width:116px;font:inherit;color:#eef4ff;background:none;border:0;padding:0;cursor:pointer;text-align:center;opacity:var(--djup,1);will-change:transform;}" +
    // Planeten: ljus sida mot solen, skugga på andra sidan och en atmosfär i ämnets färg.
    ".ev-nod i{position:relative;display:grid;place-items:center;width:60px;height:60px;margin:0 auto 6px;border-radius:50%;font-style:normal;font-size:26px;"
      + "background:radial-gradient(circle at 34% 27%,color-mix(in srgb,var(--ton) 35%,#fff),color-mix(in srgb,var(--ton) 88%,#0a1124) 34%,color-mix(in srgb,var(--ton) 38%,#05060f) 74%,#05060f);"
      + "box-shadow:0 0 20px 1px color-mix(in srgb,var(--ton) 55%,transparent),inset -7px -9px 15px rgba(0,0,0,.5),inset 3px 4px 7px rgba(255,255,255,.35);transition:box-shadow .16s;}" +
    // Den egna bilens planeter bär en ring, så att de går att skilja från de allmänna.
    ".ev-nod[hidden]{display:none;}.ev-nod-min:not(.ev-nod-mitt) i::after{content:'';position:absolute;left:-15px;right:-15px;top:21px;height:18px;border-radius:50%;border:3px solid color-mix(in srgb,var(--ton) 72%,#fff);border-top-color:transparent;transform:rotate(-16deg);opacity:.9;}" +
    ".ev-nod strong{display:block;font-size:13px;line-height:1.2;text-shadow:0 1px 4px #03040a,0 0 9px #03040a,0 0 14px #03040a;}" +
    ".ev-nod em{font-style:normal;}.ev-nod span{display:block;line-height:1.25;text-shadow:0 1px 4px #03040a,0 0 8px #03040a;font-size:11.5px;color:rgba(215,228,255,.88);font-variant-numeric:tabular-nums;}" +
    ".ev-nod:hover,.ev-nod:focus-visible,.ev-nod[aria-pressed='true']{opacity:1;outline:none;}" +
    ".ev-nod:hover i,.ev-nod:focus-visible i,.ev-nod[aria-pressed='true'] i{box-shadow:0 0 0 3px #fde68a,0 0 34px 9px color-mix(in srgb,var(--ton) 75%,transparent),inset -7px -9px 15px rgba(0,0,0,.35),inset 3px 4px 7px rgba(255,255,255,.45);}" +
    ".ev-nod[aria-pressed='true']:not(.ev-nod-mitt){width:160px;}.ev-nod[aria-pressed='true'] strong{color:#fcd34d;}" +
    // Solen: en korona som snurrar och andas. Bara transform och opacitet rör sig.
    ".ev-nod-mitt{left:50%;top:47%;transform:translate(-50%,-50%);z-index:10;}" +
    ".ev-nod-mitt i{width:78px;height:78px;font-size:35px;background:radial-gradient(circle at 42% 38%,#fffbeb,#fde047 32%,#f59e0b 66%,#c2410c);box-shadow:0 0 34px 10px rgba(251,191,36,.6),0 0 80px 24px rgba(249,115,22,.32);}" +
    ".ev-nod-mitt:hover i,.ev-nod-mitt:focus-visible i,.ev-nod-mitt[aria-pressed='true'] i{box-shadow:0 0 0 3px #fff7d6,0 0 44px 16px rgba(251,191,36,.75),0 0 100px 34px rgba(249,115,22,.4);}" +
    ".ev-nod-mitt i::before{content:'';position:absolute;inset:-26px;z-index:-1;border-radius:50%;background:repeating-conic-gradient(rgba(253,224,71,.42) 0 7deg,transparent 7deg 22deg);"
      + "-webkit-mask:radial-gradient(circle,#000 52%,transparent 71%);mask:radial-gradient(circle,#000 52%,transparent 71%);animation:ev-korona 26s linear infinite;}" +
    "@keyframes ev-korona{to{transform:rotate(360deg)}}" +
    ".ev-hubb-rubrik{display:flex;align-items:center;gap:10px;padding:8px 2px 5px;border-bottom:2px solid var(--ton);font-size:15px;color:#fff;}" +
    ".ev-hubb-rubrik[hidden]{display:none;}.ev-hubb-rubrik strong span{font-weight:500;font-size:12.5px;color:rgba(205,222,255,.7);}" +
    ".ev-hubb-rubrik::before{display:none;}" +
    ".ev-hubb-rubrik button{margin-left:auto;font:inherit;font-size:12px;font-weight:600;padding:5px 11px;border-radius:999px;cursor:pointer;color:#fcd34d;background:rgba(251,191,36,.1);border:1px solid rgba(251,191,36,.35);}" +
    ".ev-hubb-rubrik button:hover,.ev-hubb-rubrik button:focus-visible{background:#fbbf24;color:#1c1400;outline:none;}" +
    "@media (max-width:480px){.ev-karta{height:420px;}.ev-nod{width:74px;}.ev-nod[aria-pressed='true']:not(.ev-nod-mitt){width:92px;}.ev-nod i{width:46px;height:46px;font-size:20px;}.ev-nod strong{font-size:11.5px;}.ev-nod span{font-size:11px;}.ev-nod-mitt i{width:58px;height:58px;font-size:26px;}.ev-nod-min:not(.ev-nod-mitt) i::after{left:-11px;right:-11px;top:15px;height:15px;}}" +
    "@media (prefers-reduced-motion:reduce){.ev-nod-mitt i::before{animation:none;}}" +
    // När duken ritar kloten bär knappen bara ikonen, texten och markeringen runt det valda.
    ".ev-karta-ritad .ev-nod i{background:none;box-shadow:none;text-shadow:0 1px 5px rgba(3,4,10,.75);}.ev-karta-ritad .ev-nod-mitt i::before,.ev-karta-ritad .ev-nod.ev-nod-min i::after{display:none;}" +
    ".ev-karta-ritad .ev-nod:hover i,.ev-karta-ritad .ev-nod:focus-visible i,.ev-karta-ritad .ev-nod[aria-pressed='true'] i{box-shadow:0 0 0 2px #fde68a,0 0 18px 3px rgba(253,230,138,.45);}" +
    ".ev-karta::after{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:30;box-shadow:inset 0 1px 0 rgba(219,234,254,.28),inset 0 0 60px rgba(2,3,10,.6);}" +
    // Diagrammen och begreppen under texten på varje kort.
    ".ev-st{display:grid;gap:6px;margin:3px 0;}" +
    ".ev-st-rad{display:grid;grid-template-columns:1fr auto;gap:2px 8px;font-size:11.5px;line-height:1.35;color:rgba(215,228,255,.85);}" +
    ".ev-st-rad b{color:#fff;white-space:nowrap;font-variant-numeric:tabular-nums;}" +
    ".ev-st-bar{grid-column:1/-1;height:8px;border-radius:99px;background:rgba(255,255,255,.08);overflow:hidden;}" +
    ".ev-st-bar i{display:block;height:100%;border-radius:99px;background:var(--ton);}" +
    ".ev-hel .ev-st-rad{font-size:13px;}.ev-hel .ev-st-bar{height:12px;}" +
    ".ev-bg{display:block;margin:3px 0;padding:8px 7px 9px;border-radius:9px;background:rgba(255,255,255,.045);}" +
    ".ev-bg-namn{display:block;font-size:11px;color:rgba(190,210,245,.8);margin-bottom:7px;}.ev-bg-namn strong{color:#fff;}" +
    ".ev-bg-steg{display:flex;align-items:flex-start;gap:2px;max-width:420px;}" +
    ".ev-bg-ruta{flex:1 1 0;min-width:0;text-align:center;font-size:10.5px;line-height:1.3;color:rgba(225,235,255,.88);hyphens:auto;overflow-wrap:break-word;}" +
    ".ev-bg-ruta i{display:grid;place-items:center;width:34px;height:34px;margin:0 auto 5px;border-radius:9px;font-style:normal;font-size:17px;background:color-mix(in srgb,var(--ton) 22%,transparent);}" +
    ".ev-bg-pil{flex:none;font-size:17px;line-height:34px;color:var(--ton);}" +
    ".ev-vid:hover .ev-bg-pil{animation:ev-bg-pil .7s ease-in-out infinite alternate;}" +
    "@keyframes ev-bg-pil{from{transform:translateX(-1px)}to{transform:translateX(2px)}}" +
    "@media (prefers-reduced-motion:reduce){.ev-vid:hover .ev-bg-pil{animation:none;}}" +
    // Nybörjarguiden. Korten släpper annars inte igenom pekaren, men här är det länkarna i kortet som gäller.
    ".ev-tips-lank{flex:none;font-weight:700;color:#fcd34d;}" +
    ".ev-vg a{pointer-events:auto;}" +
    ".ev-vg-rad{display:flex;gap:15px;padding:12px 13px 13px;}" +
    ".ev-vg-bild{position:relative;flex:none;width:228px;align-self:flex-start;aspect-ratio:16/9;border-radius:9px;overflow:hidden;}" +
    ".ev-vg-bild img{width:100%;height:100%;object-fit:cover;display:block;}.ev-vg-bild .ev-vid-play{opacity:1;transform:none;}" +
    ".ev-vg-info{display:flex;flex-direction:column;gap:7px;min-width:0;}.ev-vg-titel{font-size:14.5px;color:#fff;line-height:1.35;}" +
    ".ev-vg-kapitel{display:flex;flex-wrap:wrap;gap:6px;}" +
    ".ev-vg-kapitel a{font-size:12px;font-weight:600;padding:5px 10px;border-radius:999px;text-decoration:none;color:#fecdd3;background:rgba(251,113,133,.13);border:1px solid rgba(251,113,133,.32);}" +
    ".ev-vg-kapitel a:hover,.ev-vg-kapitel a:focus-visible{background:#fbbf24;border-color:#fbbf24;color:#1c1400;outline:none;}" +
    ".ev-vg-kapitel small{font-size:11px;opacity:.75;font-variant-numeric:tabular-nums;}" +
    "@media (max-width:640px){.ev-vg-rad{flex-direction:column;}.ev-vg-bild{width:100%;}}" +
    ".ev-tips-helt{cursor:default !important;}.ev-tips-helt .ev-tips-mer{display:none;}" +
    ".ev-tips-dagens .ev-vid-kort{background:linear-gradient(120deg,#2a2412,#101a33 65%);}" +
    ".ev-tips-dagens .ev-tips-text{font-size:14.5px;line-height:1.6;}" +
    // Breda kort växer mindre vid hovring, annars sticker de ut utanför rutan.
    ".ev-hel:hover .ev-vid-kort,.ev-hel:focus-visible .ev-vid-kort,.ev-hel:hover::before,.ev-hel:focus-visible::before{transform:scale(1.015);}" +
    "@media (max-width:480px){.ev-nyh-topp{flex-wrap:wrap;gap:5px 7px;}.ev-nyh-ny{margin-left:0;}#ev-nyhetsvagg .ev-vid-grid,#ev-tipsvagg .ev-vid-grid{grid-template-columns:repeat(2,minmax(0,1fr));}.ev-topp-lista{grid-template-columns:1fr 1fr;gap:6px;}.ev-topp-bil{padding:6px 8px;gap:7px;}.ev-topp .ev-vid-text,.ev-nyh .ev-vid-text{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;}}" +
    "@media (max-width:480px){.ev-vid-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:14px 10px;}.ev-vid-scen{height:72vh;}}" +
    "@media (prefers-reduced-motion:reduce){.ev-vid-kort,.ev-vid::before,.ev-vid-play,.ev-vid-bild img{transition:none;}"
      + ".ev-vid:hover .ev-vid-kort,.ev-vid:focus-visible .ev-vid-kort,.ev-vid:hover::before,.ev-vid:focus-visible::before,"
      + ".ev-vid:hover .ev-vid-bild img,.ev-vid:focus-visible .ev-vid-bild img{transform:none;}"
      + ".ev-vid:hover .ev-vid-kort::after,.ev-vid:focus-visible .ev-vid-kort::after{animation:none;opacity:0;}}" +
    // Korten inne i området behöver luft mellan sig, annars ser de ut som ett enda långt kort.
    ".ev-carousel-area .ev-funfact-card{margin-bottom:12px;}" +
    ".ev-stations-toggle{width:100%;display:flex;align-items:center;justify-content:center;gap:9px;background:linear-gradient(135deg,rgba(59,130,246,0.16),rgba(37,99,235,0.10));border:1.5px solid rgba(59,130,246,0.38);border-radius:12px;color:#93c5fd;font-size:13.5px;font-weight:700;font-family:inherit;padding:13px 16px;cursor:pointer;transition:background .2s,border-color .2s,color .2s;margin:4px 0 14px;}" +
    ".ev-stations-toggle:hover{background:linear-gradient(135deg,rgba(59,130,246,0.26),rgba(37,99,235,0.16));border-color:rgba(59,130,246,0.62);color:#bfdbfe;}" +
    ".ev-stations-toggle .ev-chevron{font-size:10px;transition:transform .25s;}" +
    ".ev-stations-toggle[aria-expanded='true'] .ev-chevron{transform:rotate(180deg);}" +
    // Glödet pulsar BARA i hopfällt läge. Öppet är innehållet redan framme, och en knapp som
    // fortsätter blinka när den gjort sitt är bara störande.
    "@keyframes ev-glow-pulse{0%,100%{box-shadow:0 0 16px rgba(59,130,246,0.16)}50%{box-shadow:0 0 30px rgba(59,130,246,0.40)}}" +
    ".ev-stations-toggle[aria-expanded='false']{animation:ev-glow-pulse 2.8s ease-in-out infinite;}" +
    "@media (prefers-reduced-motion:reduce){.ev-stations-toggle[aria-expanded='false']{animation:none;box-shadow:0 0 18px rgba(59,130,246,0.22);}}" +
    // ── Jämför bilarna: en egen bild per blad (2026-12-25), och listan som en trumma ──
    // Blått är talet, bärnsten är alltid den valda bilen.
    ".ev-jb{margin:4px 0 12px;padding:12px 10px 10px;border-radius:14px;background:radial-gradient(80% 60% at 50% 40%,rgba(59,130,246,.14),transparent 75%),rgba(4,9,22,.55);border:1px solid rgba(59,130,246,.16);}" +
    ".ev-jb svg{display:block;width:100%;max-width:540px;height:auto;margin:0 auto;overflow:visible;font-family:inherit;}.ev-jb text{fill:#a9c3ee;font-size:11.5px;font-weight:600;}" +
    ".ev-jb [data-till]{cursor:pointer;}.ev-jb-axel{stroke:rgba(147,197,253,.2);stroke-width:1;fill:none;}.ev-jb-led{stroke:#93c5fd;stroke-width:1.2;fill:none;}" +
    ".ev-jb-alla{fill:#7f93b8;opacity:.5;}.ev-jb-alla:hover{fill:#fff;opacity:1;}.ev-jb-alla-l{stroke:#7f93b8;stroke-width:1.2;opacity:.4;fill:none;}" +
    ".ev-jb-m circle{fill:#2563eb;stroke:#bfdbfe;stroke-width:1.5;}.ev-jb-m text{fill:#fff;font-size:11px;font-weight:800;text-anchor:middle;}.ev-jb-m.ev-jb-din circle{fill:#f59e0b;stroke:#fef3c7;}.ev-jb-m.ev-jb-din text{fill:#1a1305;}" +
    ".ev-jb-m>g{transform-box:fill-box;transform-origin:center;animation:ev-jb-in .45s cubic-bezier(.22,1,.36,1) calc(var(--i)*90ms + .1s) backwards;}@keyframes ev-jb-in{from{transform:scale(0);}}" +
    ".ev-jb-not{margin:8px 0 10px;text-align:center;font-size:.76rem;line-height:1.4;color:#a9c3ee;}" +
    ".ev-jb-bilar{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:4px 8px;}" +
    ".ev-jb-bil{display:flex;align-items:center;gap:8px;min-width:0;min-height:36px;margin:0;padding:5px 8px;border:0;border-radius:10px;background:rgba(147,197,253,.06);box-shadow:none;color:#dbe7ff;font-family:inherit;font-size:.8rem;font-weight:600;line-height:1.3;letter-spacing:0;text-transform:none;text-align:left;cursor:pointer;transition:background .2s;}" +
    ".ev-jb-bil:hover{background:rgba(147,197,253,.15);color:#fff;}.ev-jb-bil:focus-visible,.ev-fact-scroll:focus-visible{outline:2px solid #fbbf24;outline-offset:-2px;}" +
    ".ev-jb-nr{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;padding:0 5px;box-sizing:border-box;border-radius:99px;background:#2563eb;box-shadow:inset 0 0 0 1.5px #bfdbfe;color:#fff;font-size:.72rem;font-weight:800;}" +
    ".ev-jb-bil.ev-jb-din{background:rgba(245,158,11,.14);}.ev-jb-din .ev-jb-nr{background:#f59e0b;box-shadow:inset 0 0 0 1.5px #fef3c7;color:#1a1305;}" +
    ".ev-jb-namn{flex:1;min-width:0;overflow-wrap:anywhere;}.ev-jb-bil b{flex:none;color:#fff;font-weight:800;white-space:nowrap;font-variant-numeric:tabular-nums;}" +
    ".ev-pelare{position:relative;width:var(--b);height:calc(var(--h)*var(--ph));transform-style:preserve-3d;transform-origin:50% 100%;transform:rotateX(-13deg) rotateY(-24deg);transition:transform .35s cubic-bezier(.22,1,.36,1);animation:ev-pelare .75s cubic-bezier(.22,1,.36,1) calc(var(--i)*90ms) backwards;}" +
    "@keyframes ev-pelare{from{transform:rotateX(-13deg) rotateY(-70deg) scaleY(.02);}}" +
    ".ev-pelare i{position:absolute;left:0;bottom:0;width:var(--b);height:100%;transform:translateZ(calc(var(--b)/2));background:linear-gradient(180deg,var(--ton),color-mix(in srgb,var(--ton) 66%,#060c1a));}" +
    ".ev-pelare i:nth-child(2){transform:rotateY(90deg) translateZ(calc(var(--b)/2));background:linear-gradient(180deg,color-mix(in srgb,var(--ton) 58%,#060c1a),color-mix(in srgb,var(--ton) 36%,#060c1a));}" +
    // Vänstersidan syns bara när pelaren vrids vid hovring; den är den andra pseudosidan.
    ".ev-pelare::before{content:'';position:absolute;left:0;bottom:0;width:var(--b);height:100%;transform:rotateY(-90deg) translateZ(calc(var(--b)/2));background:linear-gradient(180deg,color-mix(in srgb,var(--ton) 58%,#060c1a),color-mix(in srgb,var(--ton) 36%,#060c1a));}" +
    ".ev-pelare i:nth-child(3){bottom:auto;top:calc(var(--b)/-2);height:var(--b);transform:rotateX(90deg);background:color-mix(in srgb,var(--ton) 55%,#fff);}" +
    ".ev-pelare::after{content:'';position:absolute;left:-12px;bottom:calc(var(--b)/-2 - 12px);width:calc(var(--b) + 24px);height:calc(var(--b) + 24px);transform:rotateX(90deg);border-radius:12px;background:radial-gradient(closest-side,color-mix(in srgb,var(--ton) 60%,transparent),transparent);}" +
    ".ev-rl{border-radius:14px;overflow:hidden;background:rgba(4,9,22,.6);border:1px solid rgba(59,130,246,.2);}" +
    ".ev-rl-rad{display:grid;grid-template-columns:30px minmax(0,1fr) 84px 74px;align-items:center;gap:0 8px;box-sizing:border-box;margin-bottom:5px;padding:7px 12px 8px 8px;border-radius:10px;"
      + "background:linear-gradient(180deg,rgba(38,60,108,.62),rgba(20,33,66,.62));box-shadow:inset 0 1px 0 rgba(191,219,254,.14),0 5px 10px -7px #000;color:#e8efff;font-size:.84rem;line-height:1.35;}" +
    ".ev-rl-topp{margin:0;padding:8px 20px 8px 16px;border-radius:0;background:rgba(59,130,246,.1);box-shadow:none;border-bottom:1px solid rgba(59,130,246,.2);font-size:.68rem;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#a9c3ee;}" +
    ".ev-fact-scroll{position:relative;height:300px;overflow-y:auto;overflow-x:hidden;padding:8px 8px 3px;box-sizing:border-box;scrollbar-width:thin;scrollbar-color:rgba(147,197,253,.35) transparent;}" +
    ".ev-rl-nr{font-size:.74rem;font-weight:700;color:#9fb6e0;text-align:center;font-variant-numeric:tabular-nums;}" +
    ".ev-rl-namn{min-width:0;font-weight:600;overflow-wrap:anywhere;}" +
    ".ev-rl-v1,.ev-rl-v2{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;}.ev-rl-v1{font-weight:800;color:#93c5fd;}.ev-rl-v2{color:#d3def5;}.ev-rl-topp .ev-rl-v1,.ev-rl-topp .ev-rl-v2{font-weight:700;color:inherit;white-space:normal;}" +
    // Punkten står på en linje från noll till listans största tal. WLTP: punkten är den verkliga
    // räckvidden och strecket går ut till den officiella.
    ".ev-rl-ror{--p:calc((100% - 9px)*var(--v));position:relative;display:block;height:9px;margin-top:4px;background:linear-gradient(rgba(147,197,253,.22),rgba(147,197,253,.22)) center/100% 1px no-repeat;}" +
    ".ev-rl-ror::before,.ev-rl-ror::after{content:'';position:absolute;box-sizing:border-box;}" +
    ".ev-rl-ror::before{display:none;left:var(--p);width:calc((100% - 9px)*(var(--hel,0) - var(--v)) + 9px);top:0;height:9px;border-right:2px solid #93c5fd;background:linear-gradient(#93c5fd,#93c5fd) center/100% 1.5px no-repeat;}.ev-rl-ror[style*='--hel']::before{display:block;}" +
    ".ev-rl-ror::after{left:var(--p);top:0;width:9px;height:9px;border-radius:50%;background:#60a5fa;}" +
    ".ev-rl-vald{background:linear-gradient(180deg,rgba(146,94,12,.78),rgba(92,58,8,.78));box-shadow:inset 0 0 0 1.5px #f59e0b,0 0 18px -6px rgba(251,191,36,.8);}" +
    ".ev-rl-vald .ev-rl-nr,.ev-rl-vald .ev-rl-v1,.ev-rl-vald .ev-rl-v2{color:#fde68a;}" +
    ".ev-rl-vald .ev-rl-ror::after{background:#fbbf24;}" +
    ".ev-rl-namn .ev-picker-din{white-space:nowrap;}" +
    ".ev-rl-blink{animation:ev-rl-blink 1.5s ease-out .25s;}@keyframes ev-rl-blink{0%,55%{filter:brightness(1.7);}100%{filter:none;}}" +
    "@media (max-width:600px){#ev-fact-carousel{padding:14px 10px;}#ev-fact-carousel .ev-fact-slide>.ev-funfact-icon{display:none;}"
      + ".ev-jb{padding:10px 6px 8px;}.ev-jb text{font-size:12.5px;}.ev-jb-bilar{grid-template-columns:1fr;}"
      + ".ev-rl-rad{grid-template-columns:24px minmax(0,1fr) 58px 60px;gap:0 5px;padding:7px 7px 8px 3px;font-size:.78rem;}.ev-rl-topp{padding:8px 12px 8px 8px;font-size:.62rem;letter-spacing:0;}.ev-fact-scroll{padding:8px 5px 3px;}"
      // Namnet får hela bredden, siffrorna en egen rad under.
      + ".ev-fact-scroll .ev-rl-rad{grid-template:'nr namn namn' auto 'nr v1 v2' auto / 26px 1fr 1fr;row-gap:5px;padding-right:10px;}.ev-fact-scroll .ev-rl-nr{grid-area:nr;}.ev-fact-scroll .ev-rl-namn{grid-area:namn;}"
      + ".ev-fact-scroll .ev-rl-v1{grid-area:v1;text-align:left;}.ev-fact-scroll .ev-rl-v2{grid-area:v2;}}" +
    "@media (prefers-reduced-motion:reduce){.ev-pelare{animation:none;transition:none;}.ev-rl-blink,.ev-jb-m>g{animation:none;}}" +
    ".ev-fact-progress{height:2px;border-radius:2px;background:rgba(147,197,253,0.14);overflow:hidden;margin-top:12px;}" +
    ".ev-fact-progress-bar{height:100%;width:0;background:linear-gradient(90deg,#3b82f6,#60a5fa);border-radius:2px;}" +
    ".ev-fact-progress-bar.ev-run{animation:ev-fact-fill 9s linear forwards;}" +
    "@keyframes ev-fact-fill{from{width:0}to{width:100%}}" +
    "@keyframes ev-slide-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}" +
    "@keyframes ev-slide-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(-8px)}}" +
    ".ev-slide-entering{animation:ev-slide-in .5s cubic-bezier(.22,1,.36,1) forwards;}" +
    ".ev-slide-leaving{animation:ev-slide-out .35s ease forwards;pointer-events:none;position:absolute;top:0;left:0;width:100%;}" +

    // Källfelsrutan. Stilen bor HÄR och inte i sidans <style>: `.ev-status` gör det, och
    // WP-sidan är en manuell kopia som inte uppdateras av en deploy — en ny klass där hade
    // synts först vid nästa omklistring. Dämpad varning, inte larm: felet ligger hos källan
    // och användaren har inget att åtgärda, bara att veta.
    // Uppmaningen ovanför tipsen innan en bil är vald - samma dämpade ton som .ev-status.
    ".ev-valj-bil{text-align:center;padding:4px 20px 18px;color:var(--muted);font-size:.92rem;}" +
    ".ev-kallfel{padding:18px 20px;border:1.5px solid rgba(251,191,36,.35);border-radius:12px;background:rgba(251,191,36,.07);color:#fde68a;line-height:1.5;text-align:left;}" +

    // --- Märkesväljaren -----------------------------------------------------
    // Ligger här och inte i sidans <style> av samma skäl som allt annat i den här
    // funktionen: WP-sidan är en manuell kopia och uppdateras inte av en deploy.
    ".ev-picker{position:relative;}" +
    // Avtryckaren är byggd att se ut EXAKT som .ev-select — samma padding, ram, radie och
    // fokusring — så bytet inte läser som ett främmande element mitt i formuläret.
    ".ev-picker-trigger{width:100%;display:flex;align-items:center;gap:10px;padding:9px 14px 9px 9px;background:#060c1a;border:1.5px solid rgba(59,130,246,0.18);border-radius:10px;color:#f0f4ff;font-size:.92rem;font-family:inherit;text-align:left;cursor:pointer;transition:border-color .2s,box-shadow .2s;}" +
    ".ev-picker-trigger:hover{border-color:rgba(59,130,246,0.45);}" +
    ".ev-picker-trigger:focus-visible{outline:none;border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,0.15);}" +
    ".ev-picker-open .ev-picker-trigger{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,0.15);}" +
    ".ev-picker-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:rgba(200,215,255,0.5);}" +
    ".ev-picker-vald{color:#f0f4ff;font-weight:600;}" +
    ".ev-picker-chevron{color:#3b82f6;font-size:.8rem;transition:transform .25s cubic-bezier(.22,1,.36,1);}" +
    ".ev-picker-open .ev-picker-chevron{transform:rotate(180deg);}" +

    // Emblemet: monogram i märkets färg. --emblem sätts per knapp, så en enda regel bär
    // alla 64 märkena i stället för 64 klasser.
    ".ev-picker-emblem{flex-shrink:0;width:34px;height:34px;border-radius:9px;display:flex;align-items:center;justify-content:center;font-size:.72rem;font-weight:800;letter-spacing:.02em;color:var(--emblem,#93c5fd);background:color-mix(in srgb,var(--emblem,#3b82f6) 14%,transparent);border:1.5px solid color-mix(in srgb,var(--emblem,#3b82f6) 38%,transparent);box-shadow:inset 0 1px 0 rgba(255,255,255,.06);transition:transform .2s cubic-bezier(.22,1,.36,1),box-shadow .2s;}" +
    // color-mix saknas i äldre webbläsare och ger då ingen bakgrund alls — reservregeln
    // nedan körs bara där stödet fattas och håller plattan synlig.
    "@supports not (background:color-mix(in srgb,red 10%,transparent)){.ev-picker-emblem{background:rgba(59,130,246,.14);border-color:rgba(59,130,246,.38);}}" +
    ".ev-picker-emblem-tom{color:#3b82f6;background:rgba(59,130,246,.1);border-color:rgba(59,130,246,.25);font-size:1rem;}" +
    ".ev-picker-emblem-sm{width:26px;height:26px;border-radius:7px;font-size:.62rem;}" +
    // Bildplattan ar VIT: emblemen ar gjorda for ljus botten, och pa den morka plattan var
    // Mercedes-stjarnan, VW-ringen, Audi-ringarna och Fords markbla oval nastan osynliga.
    // Matt pa kontaktark innan valet gjordes.
    ".ev-picker-emblem-bild{background:#fff;border-color:rgba(255,255,255,.55);padding:4px;}" +
    ".ev-picker-emblem-bild img{width:100%;height:100%;object-fit:contain;display:block;}" +
    ".ev-picker-emblem-sm.ev-picker-emblem-bild{padding:3px;}" +

    // --- Väntelaget: avtryckaren medan tjänsten vaknar ------------------------
    // Texten ensam räckte inte. En knapp som byter ord men i övrigt ser exakt likadan
    // ut läser som att sidan står still — och "står still" är precis det beskedet ska
    // motbevisa. Rörelsen är beviset: så länge något snurrar pågår det något. Uppvak-
    // ningen är mätt till 115-121 s, alltså en lång stund att hålla någon lugn.
    //
    // Svepet ligger i background-IMAGE, inte i ett absolut ::after över knappen: ett
    // positionerat pseudoelement målas OVANPÅ texten och tvättar ur den (samma fälla
    // som en gång bleknade korttexterna). background-image målas över background-color
    // men under innehållet.
    ".ev-picker-vantar .ev-picker-trigger{cursor:progress;border-color:rgba(59,130,246,.42);background-image:linear-gradient(100deg,transparent 30%,rgba(96,165,250,.16) 50%,transparent 70%);background-size:220% 100%;background-repeat:no-repeat;animation:ev-picker-svep 2.4s linear infinite;}" +
    "@keyframes ev-picker-svep{from{background-position:120% 0}to{background-position:-120% 0}}" +
    // Ringen sitter UTANFÖR plattan (inset:-4px), så blixten inuti står kvar orörd:
    // snurran ska läsa som att något laddas, inte som att ikonen bytts ut.
    ".ev-picker-vantar .ev-picker-emblem-tom{position:relative;box-shadow:0 0 14px rgba(96,165,250,.3),inset 0 1px 0 rgba(255,255,255,.06);animation:ev-picker-blixt 1.6s ease-in-out infinite;}" +
    // Hela ringen är svagt tänd och BARA toppbågen ljus: utan spåret syns en ensam båge
    // knappt mot den mörka plattan — den lästes som en kantartefakt i första provet.
    // RUND, trots att plattan är en rundad fyrkant: en roterande fyrkant läser som att
    // ikonen står och vickar, en cirkel som att något laddas.
    ".ev-picker-vantar .ev-picker-emblem-tom::after{content:'';position:absolute;inset:-5px;border-radius:50%;border:2.5px solid rgba(96,165,250,.17);border-top-color:#7dd3fc;border-right-color:rgba(125,211,252,.55);animation:ev-picker-snurr .85s linear infinite;pointer-events:none;}" +
    "@keyframes ev-picker-snurr{to{transform:rotate(360deg)}}" +
    "@keyframes ev-picker-blixt{0%,100%{opacity:.6;transform:scale(1)}50%{opacity:1;transform:scale(1.07)}}" +
    // Skimret får bara finnas där background-clip:text går att lita på: utan vakten blir
    // color:transparent en OSYNLIG text i de webbläsare som inte klipper, alltså värre
    // än ingen effekt alls.
    "@supports ((-webkit-background-clip:text) or (background-clip:text)){" +
      ".ev-picker-vantar .ev-picker-text{background-image:linear-gradient(100deg,rgba(200,215,255,.45) 30%,#dbeafe 50%,rgba(200,215,255,.45) 70%);background-size:220% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:ev-picker-svep 2.4s linear infinite;}}" +
    // Rörelsen är en förklaring, inte en dekoration — den som stängt av animationer ska
    // ändå se att knappen väntar. Ringen och den tända ramen står kvar, stilla.
    "@media (prefers-reduced-motion:reduce){.ev-picker-vantar .ev-picker-trigger,.ev-picker-vantar .ev-picker-text,.ev-picker-vantar .ev-picker-emblem-tom,.ev-picker-vantar .ev-picker-emblem-tom::after{animation:none;}}" +

    ".ev-picker-panel{position:absolute;z-index:60;left:0;right:0;top:calc(100% + 8px);background:#0d1526;border:1.5px solid rgba(59,130,246,0.28);border-radius:14px;box-shadow:0 18px 44px rgba(0,0,0,.55);padding:12px;animation:ev-picker-in .22s cubic-bezier(.22,1,.36,1);}" +
    "@keyframes ev-picker-in{from{opacity:0;transform:translateY(-6px) scale(.985)}to{opacity:1;transform:none}}" +
    ".ev-picker-search{width:100%;padding:9px 12px;margin-bottom:10px;background:#060c1a;border:1.5px solid rgba(59,130,246,.2);border-radius:9px;color:#f0f4ff;font-size:.86rem;font-family:inherit;}" +
    ".ev-picker-search:focus{outline:none;border-color:#3b82f6;}" +
    ".ev-picker-search::placeholder{color:rgba(200,215,255,.35);}" +

    // De två stegen ligger sida vid sida i ett dubbelbrett spår som skjuts i sidled. Att
    // glida är inte dekoration: det visar att modellerna ligger INUTI märket man tryckte på,
    // så vägen tillbaka blir självklar.
    ".ev-picker-steps{display:flex;width:200%;transition:transform .32s cubic-bezier(.22,1,.36,1);}" +
    ".ev-picker-steps.ev-picker-at-models{transform:translateX(-50%);}" +
    ".ev-picker-step{width:50%;flex-shrink:0;max-height:326px;overflow-y:auto;overscroll-behavior:contain;}" +
    "@media (prefers-reduced-motion:reduce){.ev-picker-steps{transition:none;}.ev-picker-panel{animation:none;}}" +

    ".ev-picker-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(148px,1fr));gap:7px;padding:1px;}" +
    ".ev-picker-brand{display:flex;align-items:center;gap:9px;padding:8px;background:rgba(59,130,246,.04);border:1.5px solid rgba(59,130,246,.14);border-radius:11px;cursor:pointer;font-family:inherit;text-align:left;transition:border-color .16s,background .16s,transform .16s;}" +
    // GLÖDEN vid hover är bärnsten och inte blå. Blått är appens grundton — knappar, ramar,
    // reglage — så en blå hover säger inte "här är du" utan bara "här är ännu ett element".
    // Bärnsten är samma färg som karusellens och flikarnas accent, alltså redan husets, men
    // används ingen annanstans som yta. Glöden ligger i box-shadow och inte i bakgrunden:
    // en ljusare platta hade tävlat med de vita emblemplattorna om uppmärksamheten.
    ".ev-picker-brand{transition:border-color .16s,background .16s,transform .16s,box-shadow .16s;}" +
    ".ev-picker-brand:hover{background:rgba(251,191,36,.09);border-color:rgba(251,191,36,.5);"
      + "transform:translateY(-1px);"
      + "box-shadow:0 0 0 1px rgba(251,191,36,.22),0 5px 20px -6px rgba(251,191,36,.5);}" +
    ".ev-picker-brand:hover .ev-picker-brand-name{color:#fde68a;}" +
    ".ev-picker-brand:hover .ev-picker-brand-count{color:rgba(251,191,36,.55);}" +
    // Emblemet lyfts OCH får sin egen halo, så både monogram och vit bildplatta reagerar.
    ".ev-picker-brand:hover .ev-picker-emblem{transform:scale(1.07);box-shadow:0 0 13px rgba(251,191,36,.5);}" +
    ".ev-picker-brand:focus-visible{outline:2px solid #3b82f6;outline-offset:2px;}" +
    ".ev-picker-brand-txt{display:flex;flex-direction:column;min-width:0;}" +
    // Långa märkesnamn kapas med ellips i stället för att bryta raden: "Mercedes-Benz" och
    // "Rolls-Royce" gjorde annars plattan dubbelt så hög som grannens.
    ".ev-picker-brand-name{font-size:.82rem;font-weight:700;color:#f0f4ff;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}" +
    ".ev-picker-brand-count{font-size:.66rem;color:rgba(200,215,255,.45);line-height:1.3;white-space:nowrap;}" +

    ".ev-picker-back-row{display:flex;align-items:center;gap:9px;padding:0 2px 10px;position:sticky;top:0;background:#0d1526;z-index:2;}" +
    ".ev-picker-back{background:none;border:none;color:#3b82f6;font-size:.78rem;font-weight:700;cursor:pointer;padding:4px 6px 4px 0;font-family:inherit;}" +
    ".ev-picker-back:hover{color:#93c5fd;}" +
    ".ev-picker-brand-head{font-size:.86rem;font-weight:800;color:#f0f4ff;}" +
    ".ev-picker-model-list{display:flex;flex-direction:column;gap:5px;padding:1px;}" +
    // Gruppen: en rubrikrad och därunder versionerna, indragna bakom en lodrät linje som
    // visar att de hör ihop. Linjen ersätter en ram — en ram runt varje grupp hade gett
    // fyra ramar i en lista med fyra modeller.
    ".ev-picker-model-group{margin-bottom:11px;}" +
    ".ev-picker-model-group:last-child{margin-bottom:0;}" +
    ".ev-picker-group-head{display:flex;align-items:baseline;gap:8px;padding:0 2px 5px;}" +
    ".ev-picker-group-namn{font-size:.72rem;font-weight:800;letter-spacing:.03em;color:#93c5fd;}" +
    ".ev-picker-group-antal{font-size:.62rem;color:rgba(191,219,254,.5);}" +
    // "Äldst först" står bara på grupper som FAKTISKT har flera generationer
    ".ev-picker-group-gen{margin-left:auto;font-size:.6rem;font-weight:700;text-transform:uppercase;" +
      "letter-spacing:.05em;color:#fbbf24;background:rgba(251,191,36,.12);" +
      "border:1px solid rgba(251,191,36,.3);border-radius:999px;padding:1px 7px;}" +
    ".ev-picker-model-group .ev-picker-model-list{padding-left:9px;border-left:2px solid rgba(59,130,246,.22);}" +

    ".ev-picker-model{display:flex;flex-direction:column;gap:2px;padding:9px 11px;background:rgba(59,130,246,.04);border:1.5px solid rgba(59,130,246,.13);border-radius:10px;cursor:pointer;font-family:inherit;text-align:left;transition:border-color .16s,background .16s;}" +
    // Modellraden får samma språk men dämpat: man har redan valt märke, och en lika stark
    // glöd på varje rad i en lista med fjorton hade blivit ett ljusspel.
    ".ev-picker-model:hover{background:rgba(251,191,36,.07);border-color:rgba(251,191,36,.4);"
      + "box-shadow:0 0 14px -5px rgba(251,191,36,.45);}" +
    ".ev-picker-model:hover .ev-picker-model-name{color:#fde68a;}" +
    ".ev-picker-model:focus-visible{outline:2px solid #3b82f6;outline-offset:2px;}" +
    ".ev-picker-model-name{font-size:.84rem;font-weight:600;color:#f0f4ff;}" +
    ".ev-picker-model-specs{font-size:.7rem;color:rgba(200,215,255,.45);}" +
    // Milen är det man faktiskt väljer bil på, så den får samma ljusblå som resten av
    // appens mätvärden — inte samma nedtonade grå som specarna omkring.
    ".ev-picker-model-mil{color:rgba(147,197,253,.92);font-weight:700;}" +
    ".ev-picker-model-saknas{color:rgba(251,191,36,.75);}" +
    // Laddeffekten står kvar men ett steg svagare: den avgör hur snabbt det går, inte
    // hur långt man kommer, och får därför inte konkurrera med milen om blicken.
    ".ev-picker-model-ladd{font-size:.66rem;color:rgba(200,215,255,.32);}" +
    ".ev-picker-model-legend{font-size:.66rem;color:rgba(200,215,255,.38);padding:0 2px 8px;line-height:1.4;}" +
    ".ev-picker-model-legend b{color:rgba(147,197,253,.7);font-weight:700;}" +
    // Namnbytesnotisen far amber, samma farg som appens ovriga "las har"-markorer
    ".ev-picker-model-alias{font-size:.68rem;color:rgba(251,191,36,.75);margin-top:2px;}" +
    ".ev-picker-tom{padding:22px 10px;text-align:center;font-size:.82rem;color:rgba(200,215,255,.45);}" +
    // --- Uppsnyggningen 2026-12-13 ---
    // Sökrutan hade width:100% PLUS sin padding och ram, och stack därför ut 26 px till
    // höger om panelen — det var det som fick väljaren att se sned ut.
    ".ev-picker-panel,.ev-picker-search{box-sizing:border-box;}" +
    // Stegen ligger bredvid varandra och glider i sidled. Det dolda steget stack ut till
    // vänster om panelen — kanten av märkesrutorna syntes bredvid modellistan. Panelen
    // klipper nu, och det dolda steget göms helt när glidningen (0,32 s) är klar.
    ".ev-picker-panel{overflow:hidden;}" +
    ".ev-picker-step{transition:visibility 0s;}" +
    ".ev-picker-at-models .ev-picker-brands,.ev-picker-steps:not(.ev-picker-at-models) .ev-picker-models{visibility:hidden;transition:visibility 0s linear .32s;}" +
    ".ev-picker-chevron{flex-shrink:0;display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;"
      + "background:rgba(59,130,246,.12);border:1px solid rgba(59,130,246,.25);color:#93c5fd;font-size:.78rem;}" +
    // Vald bil på avtryckaren: namnet på första raden, räckvidd och laddning på den andra.
    ".ev-picker-vald{display:flex;flex-direction:column;gap:1px;}" +
    ".ev-picker-vald-namn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#f0f4ff;font-weight:700;}" +
    ".ev-picker-vald-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.72rem;font-weight:500;color:rgba(200,215,255,.55);}" +
    ".ev-picker-vald-sub b{color:#93c5fd;font-weight:700;}" +
    // Modellraden: namn och specar till vänster, milen i en egen ruta till höger. Tre
    // staplade rader per bil gjorde listan dubbelt så lång som den behövde vara.
    ".ev-picker-model{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:12px;padding:8px 10px 8px 12px;}" +
    ".ev-picker-model-main{display:flex;flex-direction:column;gap:2px;min-width:0;}" +
    ".ev-picker-model-name{display:flex;align-items:center;gap:7px;line-height:1.3;}" +
    ".ev-picker-model-ladd{line-height:1.35;font-size:.7rem;color:rgba(200,215,255,.5);}" +
    ".ev-picker-model-milbox{display:flex;flex-direction:column;align-items:center;justify-content:center;min-width:62px;padding:5px 8px;"
      + "border-radius:9px;background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.2);color:#bfdbfe;font-size:.86rem;font-weight:800;line-height:1.1;font-variant-numeric:tabular-nums;}" +
    ".ev-picker-model-milbox small{font-size:.58rem;font-weight:600;color:rgba(191,219,254,.55);text-transform:uppercase;letter-spacing:.04em;margin-top:2px;}" +
    ".ev-picker-model-milbox.ev-picker-model-saknas{background:rgba(251,191,36,.08);border-color:rgba(251,191,36,.25);color:rgba(251,191,36,.8);font-size:.66rem;font-weight:700;text-align:center;}" +
    // Din bil: samma bärnsten som i Jämför bilarna, så den valda bilen ser likadan ut överallt.
    ".ev-picker-model-vald,.ev-picker-model-vald:hover{background:rgba(251,191,36,.13);border-color:rgba(251,191,36,.7);box-shadow:inset 4px 0 0 #f59e0b,0 0 16px -6px rgba(251,191,36,.6);}" +
    ".ev-picker-model-vald .ev-picker-model-name{color:#fde68a;}" +
    ".ev-picker-model-vald .ev-picker-model-milbox{background:rgba(251,191,36,.16);border-color:rgba(251,191,36,.45);color:#fde68a;}" +
    ".ev-picker-model-vald .ev-picker-model-milbox small{color:rgba(253,230,138,.65);}" +
    ".ev-picker-din{flex-shrink:0;padding:1px 7px;border-radius:99px;background:#f59e0b;color:#1a1305;font-size:.6rem;font-weight:800;letter-spacing:.02em;}" +
    ".ev-picker-brand-vald{background:rgba(251,191,36,.1);border-color:rgba(251,191,36,.65);}" +
    ".ev-picker-brand-vald .ev-picker-brand-name{color:#fde68a;}" +
    ".ev-picker-brand-vald .ev-picker-brand-count{color:rgba(251,191,36,.7);}" +
    // Under 500 px blir rutnätet två kolumner och panelen lite lägre, så tangentbordet på
    // mobilen inte täcker hela listan.
    "@media (max-width:500px){.ev-picker-grid{grid-template-columns:repeat(2,1fr);}.ev-picker-step{max-height:270px;}.ev-picker-trigger{font-size:1rem;}.ev-picker-search{font-size:1rem;}}" +
    // Hjälpraden under körsträckan
    ".ev-mil-hint{font-size:.7rem;color:rgba(200,215,255,.45);margin-top:6px;line-height:1.4;}" +
    ".ev-mil-hint b{color:rgba(147,197,253,.8);font-weight:700;}" +

    // --- DIN ELBIL: specarna i grupper i stället för en radbrytande rad -------
    // Överstyr sidans egen `.ev-specs{display:flex;flex-wrap:wrap}` med en klass som JS
    // sätter, i stället för att ändra i <style> — WP-sidan är en manuell kopia och skulle
    // annars behöva klistras om för en ren layoutändring.
    // Två klasser och inget id: sidans egen regel är `.ev-specs` med EN klass, så den här
    // vinner på specificitet utan att bero på att elementet råkar heta #ev-specs.
    // Rutnät med rubrikkolumnen först: `auto 1fr` låter rubrikerna bli precis så breda som
    // det längsta ordet och håller badgesarna vänsterjusterade på samma linje i alla tre rader.
    ".ev-specs.ev-specs-rader{display:grid;grid-template-columns:auto 1fr;gap:8px 13px;align-items:center;}" +
    ".ev-spec-row{display:flex;flex-wrap:wrap;gap:7px;align-items:center;}" +
    // Rubrikerna lånar formen av sidans egna .ev-label — samma versaler, spärrning och blågrå
    // ton — så de läser som etiketter och inte som ännu en badge.
    ".ev-spec-rubrik{font-size:.62rem;font-weight:700;text-transform:uppercase;letter-spacing:.1em;"
      + "color:rgba(147,197,253,.6);white-space:nowrap;text-align:right;}" +
    // Under 560 px ryms ingen rubrikkolumn: då står rubriken PÅ egen rad ovanför sina badges,
    // vänsterställd. Två kolumner där hade klämt ihop badgesarna till en pelare.
    "@media (max-width:560px){.ev-specs.ev-specs-rader{grid-template-columns:1fr;gap:3px;}"
      + ".ev-spec-rubrik{text-align:left;margin-top:7px;}"
      + ".ev-specs.ev-specs-rader>.ev-spec-rubrik:first-child{margin-top:0;}}" +
    // Badgesarna bär nu en ikon först; luften mellan ikon och text kommer från ordmellanslaget
    // och behöver ingen egen regel. Radhöjden däremot: emoji är högre än siffrorna och sköt
    // isär raderna olika mycket beroende på vilka badges som råkade hamna där.
    ".ev-spec-row .ev-spec-badge{line-height:1.5;}" +

    // ── Bakgrunden bakom appen (2026-09-29) ─────────────────────────────────────
    // .ev-app har ingen egen botten, så WP-temats vita sektion syntes mellan och runt de
    // mörka korten — och sidans ljusa text (källraden, "Tillåt platsåtkomst") gick knappt att
    // läsa. Nu får SEKTIONEN appen står i (temats alignfull-grupp, se installeraBakgrund)
    // appens mörka botten och ett lager glöd i appens egna färger som driver långsamt, som
    // i bilrådgivningen. Sidhuvud och sidfot rörs inte: de är temats, med temats text.
    // Bara transform och opacity animeras — inte hue-rotate, som i CarAdvice mättes till en
    // omritning per bildruta på en så här stor yta.
    ".ev-sektion{background:#060c1a!important;position:relative;isolation:isolate;}" +
    ".ev-sektion h2.wp-block-heading{color:#e8efff!important;}" +
    // max-width och margin nollas med flit: temats is-layout-constrained ger VARJE barn en
    // maxbredd på 672 px, och lagret blev ett ljusare band med raka kanter mitt i sidan.
    ".ev-sidbakgrund{position:absolute;inset:0;z-index:-1;overflow:hidden;pointer-events:none;max-width:none!important;margin:0!important;}" +
    ".ev-sidbakgrund span{position:absolute;display:block;border-radius:50%;will-change:transform,opacity;}" +
    ".ev-glod-bla{left:-15%;top:-10%;width:70%;height:60%;"
      + "background:radial-gradient(closest-side,rgba(59,130,246,.42),transparent);animation:ev-glod-a 26s ease-in-out infinite alternate;}" +
    ".ev-glod-gron{right:-18%;top:22%;width:62%;height:55%;"
      + "background:radial-gradient(closest-side,rgba(34,197,94,.30),transparent);animation:ev-glod-b 32s ease-in-out infinite alternate;}" +
    ".ev-glod-lila{left:18%;bottom:-18%;width:70%;height:55%;"
      + "background:radial-gradient(closest-side,rgba(129,140,248,.34),transparent);animation:ev-glod-a 38s ease-in-out -9s infinite alternate-reverse;}" +
    // Ett svagt rutnät, som ett kretskort — syns knappt, men ytan blir inte platt.
    ".ev-sidbakgrund::after{content:'';position:absolute;inset:0;"
      + "background-image:linear-gradient(rgba(147,197,253,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(147,197,253,.035) 1px,transparent 1px);"
      + "background-size:44px 44px;mask-image:radial-gradient(ellipse 80% 70% at 50% 40%,#000,transparent);"
      + "-webkit-mask-image:radial-gradient(ellipse 80% 70% at 50% 40%,#000,transparent);}" +
    "@keyframes ev-glod-a{0%{transform:translate3d(0,0,0) scale(1);opacity:.75;}100%{transform:translate3d(8%,6%,0) scale(1.12);opacity:1;}}" +
    "@keyframes ev-glod-b{0%{transform:translate3d(0,0,0) scale(1.05);opacity:1;}100%{transform:translate3d(-9%,-5%,0) scale(.95);opacity:.7;}}" +
    // Glas: korten släpper igenom glöden i stället för att ligga som massiva plattor.
    // backdrop-filter gör kortet till ett eget lager, så billistans z-index gäller bara inuti det.
    // Utan z-index här ligger ämneskartan (Min elbil, Allmänt om elbil) ovanpå den öppna listan.
    ".ev-sektion .ev-controls{position:relative;z-index:20;background:rgba(13,21,38,.62)!important;"
      + "-webkit-backdrop-filter:blur(16px) saturate(140%);backdrop-filter:blur(16px) saturate(140%);"
      + "box-shadow:0 18px 50px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.06);}" +
    "@media (prefers-reduced-motion:reduce){.ev-sidbakgrund span{animation:none!important;}}";
    document.head.appendChild(s);
  })();

  /**
   * Lägger bakgrundslagret i sektionen appen står i. Sektionen letas upp från .ev-app och
   * inte med ett id: WP-sidan är en manuell kopia, och temats klassnamn är det enda som är
   * stabilt. Hittas ingen alignfull-grupp (sidan byggd annorlunda) får .ev-app lagret själv.
   */
  (function installeraBakgrund() {
    function gor() {
      const app = document.querySelector(".ev-app");
      if (!app || document.querySelector(".ev-sidbakgrund")) return;
      const sektion = app.closest(".alignfull") || app;
      sektion.classList.add("ev-sektion");
      const lager = document.createElement("div");
      lager.className = "ev-sidbakgrund";
      lager.setAttribute("aria-hidden", "true");
      lager.innerHTML = '<span class="ev-glod-bla"></span><span class="ev-glod-gron"></span><span class="ev-glod-lila"></span>';
      sektion.insertBefore(lager, sektion.firstChild);
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", gor);
    else gor();
  })();

  function renderMap(userLat, userLon, stations) {
    if (!window.L) return;
    const mapEl = document.getElementById("ev-map");
    if (!mapEl) return;
    mapEl.style.display = "block";

    if (evRoutePolyline) { evRoutePolyline.remove(); evRoutePolyline = null; }

    if (!evMap) {
      evMap = L.map("ev-map", { zoomControl: true }).setView([userLat, userLon], 17);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxZoom: 19
      }).addTo(evMap);
      evMap.invalidateSize();
    } else {
      evMapMarkers.forEach(m => m.remove());
      evMapMarkers = [];
      evMap.invalidateSize();
      evMap.setView([userLat, userLon], 17);
    }

    const userIcon = L.divIcon({
      className: "",
      html: '<div style="width:18px;height:18px;border-radius:50%;background:#3b82f6;border:3px solid #fff;box-shadow:0 0 0 3px rgba(59,130,246,0.35),0 2px 8px rgba(0,0,0,0.4)"></div>',
      iconSize: [18, 18], iconAnchor: [9, 9]
    });
    evMapMarkers.push(L.marker([userLat, userLon], { icon: userIcon }).addTo(evMap).bindPopup("📍 Din position"));

    stations.forEach((s, i) => {
      if (!s.lat || !s.lon) return;
      const color = s.maxEffKw >= 100 ? "#22c55e" : s.maxEffKw >= 22 ? "#f59e0b" : "#818cf8";
      const icon = L.divIcon({
        className: "",
        html: `<div style="width:30px;height:30px;border-radius:50%;background:${color};border:2.5px solid #fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;color:#111;box-shadow:0 2px 8px rgba(0,0,0,0.45)">${i + 1}</div>`,
        iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -15]
      });
      const price = s.chargepricePerKwh || s.usageCost || "okänt pris";
      const park = parkeringFor(s);
      const popup = `<b>${s.name}</b><br>⚡ ${Math.round(s.maxEffKw)} kW · ${s.connectorType}<br>📍 ${s.distanceKm.toFixed(1)} km bort<br>💰 ${price}${park ? `<br>🅿️ ${park.text}` : ""}`;
      evMapMarkers.push(L.marker([s.lat, s.lon], { icon }).addTo(evMap).bindPopup(popup));
    });
    // Alla laddarna ska synas, inte bara kvarteret man står i.
    if (stations.length) evMap.fitBounds(L.featureGroup(evMapMarkers).getBounds().pad(0.15), { maxZoom: 17 });
  }

  function getUserId() {
    let uid = localStorage.getItem("ev-user-id");
    if (!uid) {
      uid = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem("ev-user-id", uid);
    }
    return uid;
  }

  async function loadFavorites() {
    try {
      const r = await fetch(`${API}/api/favorites/${getUserId()}`);
      state.favorites = r.ok ? await r.json() : [];
    } catch(_) { state.favorites = []; }
  }

  async function toggleFavorite(station) {
    const existing = state.favorites.find(f => Math.abs(f.lat - station.lat) < 0.0005);
    if (existing) {
      await fetch(`${API}/api/favorites/${existing.id}?userId=${getUserId()}`, { method: "DELETE" });
      state.favorites = state.favorites.filter(f => f.id !== existing.id);
    } else {
      const resp = await fetch(`${API}/api/favorites`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: getUserId(), name: station.name, address: station.address,
          lat: station.lat, lon: station.lon, maxEffKw: station.maxEffKw,
          connectorType: station.connectorType, operator: station.operator
        })
      });
      if (resp.ok) { const saved = await resp.json(); if (saved) state.favorites.push(saved); }
    }
    renderStationer();
  }

  loadFavorites();

  // Splashen kan inte överbrygga en kallstart som tar två minuter. Uppmätt 2026-08-20:
  // uppvakningen tog 121 s, och splashens tak brann av efter 45 s — mellan 51 s och 121 s
  // stod sidan färdigladdad med en rullgardin som sa "Välj bilmodell…" och innehöll noll
  // bilar. Det är samma fel som splashen byggdes mot, ett lager längre ned: väntan syns
  // inte, och då läser den som att tjänsten är trasig.
  //
  // Utbruten som egen funktion för att gå att prova: den returnerar sin egen återställare
  // i stället för att någon annan ska minnas vad som stod där förut.
  function bilVantetext(sel) {
    if (!sel || !sel.options || !sel.options.length) return null;
    const ursprunglig = sel.options[0].textContent;
    sel.options[0].textContent = "Tjänsten startar — bilarna dyker upp strax…";
    return function () { sel.options[0].textContent = ursprunglig; };
  }

  // Texten ska inte blinka förbi på en vaken tjänst; hinner svaret före tröskeln syns den
  // aldrig. Uppmätt varmt svar är ~2 s, alltså räcker inte en tröskel på någon tiondel.
  const VANTETEXT_MS = 1200;
  let aterstallBilText = null;
  const bilVantetimer = setTimeout(function () {
    aterstallBilText = bilVantetext(document.getElementById("ev-car-select"));
    // Väntetexten satt i <select>:en, och den är DOLD sedan märkesväljaren tog över — alltså
    // låg hela kallstartsbeskedet på ett element ingen ser. Skarpt fall 2026-08-28: en
    // användare tryckte på "Välj bilmärke" och ingenting hände, för väljaren avstår från att
    // öppna innan bilarna finns (`laddar`) och avtryckaren såg exakt likadan ut färdig som
    // väntande. Uppvakningen är mätt till 121 s, så det fönstret är inte litet.
    if (markesvaljare) markesvaljare.vantar();
  }, VANTETEXT_MS);

  // ---------------------------------------------------------------------------
  // MÄRKESVÄLJAREN: bilmärke först, modellerna sedan
  //
  // Rullgardinen bar 462 bilar i EN lista. Att hitta sin egen bil betydde att rulla förbi
  // 31 andra Mercedes-modeller, och märkena låg utspridda mitt bland modellnamnen. Nu är
  // det två steg: 64 märken i ett rutnät, och först när man valt märke visas det märkets
  // modeller.
  //
  // BYGGD HELT I JS, MED FLIT. WP-sidan är en manuell kopia av elbilsladdning-web.html —
  // ny markup där syns inte förrän sidan klistras om för hand. Väljaren skapas därför ur
  // den <select> som redan finns: selecten blir kvar i DOM:en (dold) och är fortfarande
  // sanningen. Väljaren sätter `sel.value` och skickar ett "change"-event, så allt nedanför
  // — state.carIndex, renderSpecs, sokStationer — körs oförändrat och märker aldrig att
  // gränssnittet bytts ut. Samma skäl som bakom att stilarna injiceras i injectStyles.
  // ---------------------------------------------------------------------------

  // Handplockade färger för de märken vi har flest bilar av; resten får en färg ur paletten
  // via namnets teckensumma, så samma märke alltid får samma färg mellan sidladdningar.
  const MARKESFARG = {
    "Tesla": "#e11d48", "BMW": "#0ea5e9", "Mercedes-Benz": "#94a3b8", "Volkswagen": "#3b82f6",
    "Audi": "#ef4444", "Volvo": "#60a5fa", "Polestar": "#e2e8f0", "Kia": "#f43f5e",
    "Hyundai": "#38bdf8", "Škoda": "#22c55e", "Porsche": "#eab308", "Renault": "#facc15",
    "Peugeot": "#3b82f6", "Citroën": "#ef4444", "Opel": "#f59e0b", "Ford": "#2563eb",
    "Toyota": "#dc2626", "Nissan": "#f87171", "MG": "#f43f5e", "BYD": "#ef4444",
    "Mini": "#fbbf24", "Fiat": "#a3e635", "CUPRA": "#f97316", "Smart": "#facc15",
    "Lexus": "#cbd5e1", "Mazda": "#60a5fa", "Honda": "#f87171", "Subaru": "#818cf8",
    "Dacia": "#4ade80", "Jeep": "#a3e635", "Alpine": "#38bdf8", "XPENG": "#22d3ee"
  };
  const RESERVPALETT = ["#3b82f6", "#22c55e", "#f59e0b", "#818cf8", "#ec4899",
                        "#14b8a6", "#f97316", "#a78bfa", "#06b6d4", "#84cc16"];

  function markesfarg(marke) {
    if (MARKESFARG[marke]) return MARKESFARG[marke];
    let sum = 0;
    for (let i = 0; i < marke.length; i++) sum += marke.charCodeAt(i);
    return RESERVPALETT[sum % RESERVPALETT.length];
  }

  /**
   * Märket ur bilnamnet. Namnen bär inget eget märkesfält — ev_spec har bara car_name —
   * så första ordet får duga, med tre uppmätta undantag bland de 462 namnen:
   *   "Alfa Romeo Junior…"  första ordet ger "Alfa", som inte är ett märke
   *   "MG4 Standard"        egen grupp bredvid "MG" — 5 bilar som hörde hemma bland de 15
   *   "firefly …"           gemener, hamnade sist i en skiftlägeskänslig sortering
   */
  function markeAv(namn) {
    const n = (namn || "").trim();
    if (/^Alfa\s+Romeo/i.test(n)) return "Alfa Romeo";
    if (/^Land\s+Rover/i.test(n)) return "Land Rover";
    const forsta = n.split(/\s+/)[0] || "";
    // "DS Automobiles" är hela märkesnamnet. Med bara första ordet blev märket "DS" och
    // modellerna hette "Automobiles N°7 FWD" — grupperingen slog ihop N°4, N°7 och N°8 till
    // en enda linje som hette "Automobiles", och då syntes felet.
    if (/^DS\s+Automobiles\b/i.test(n)) return "DS Automobiles";
    if (/^MG\d/i.test(forsta)) return "MG";
    // Källorna stavar samma märke olika: "Mercedes EQB" och "Mercedes-Benz EQA 300".
    return { firefly: "Firefly", mercedes: "Mercedes-Benz", skoda: "Škoda", cupra: "CUPRA", xpeng: "XPENG", ds: "DS Automobiles" }[forsta.toLowerCase()] || forsta;
  }

  // Modellnamnet utan märkesprefix — men BARA när prefixet faktiskt står där. "MG4 Trophy"
  // hör till märket MG utan att börja på "MG ", och att korta den till "4 Trophy" hade
  // gjort raden obegriplig.
  function modellAv(namn, marke) {
    const n = (namn || "").trim().replace(/^Mercedes (?=\S)/i, "Mercedes-Benz ").replace(/^Skoda /i, "Škoda ");
    return n.toLowerCase().startsWith(marke.toLowerCase() + " ") ? n.slice(marke.length + 1) : n;
  }

  // ── Volvos namnbyten ────────────────────────────────────────────────────────
  // C40 Recharge heter EC40 och XC40 Recharge heter EX40 på nyare årsmodeller.
  //
  // BÅDA NAMNEN STÅR KVAR I DATAN, med flit. En två-tre år gammal bil — alltså precis den
  // man köper begagnad — heter fortfarande det gamla namnet i annonsen, och specarna är
  // INTE samma: XC40 Recharge ligger på 75 kWh och 150 kW DC, EX40 på 79 kWh och 207 kW.
  // Att döpa om raden hade alltså gett en begagnad bil fel laddeffekt, och laddeffekten är
  // hela poängen med den här appen. De är samma modellinje i olika åldrar, inte dubbletter.
  //
  // Aliaset gör bara att man HITTAR rätt oavsett vilket namn man känner till: raden visar
  // det andra namnet, och sökningen matchar på båda.
  // ===== BIL UR LÄNK BÖRJAR — testas av backend/src/test/js/lank-prov.js =====
  /** Bilnamnet i ord: "MG MG5 Electric" blir mg mg5 electric, "Volkswagen ID.4" blir volkswagen id 4. */
  function evNamnOrd(namn) {
    return String(namn || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/mercedes-benz/, "mercedes").replace(/^mg (?=mg)/, "").replace(/^(mgs?\d)/, "mg $1").replace(/-/g, "")
      .split(/[^a-z0-9+#]+/).filter(Boolean);
  }
  /**
   * Bilen som CarAdvice länkar till (?bil=Tesla Model 3&kwh=55.4&km=430), som index i listan. Märke och
   * modell måste stämma. Av modellens versioner väljs den vars batteri och räckvidd ligger närmast. -1 = finns inte.
   */
  function evBilUrLank(cars, namn, kwh, km) {
    const ord = evNamnOrd(namn), krav = /^(model|id|ioniq|ds|e|ix|zs|range)$/.test(ord[1] || "") ? 3 : 2;
    if (ord.length < 2) return -1;
    const avstand = function (a, b) { return a > 0 && b > 0 ? Math.abs(a - b) / b : 0; };
    let bast = -1, minst = Infinity;
    cars.forEach(function (c, i) {
      const egna = evNamnOrd(c.name);
      for (let k = 0; k < Math.min(krav, ord.length); k++) if (egna[k] !== ord[k]) return;
      const olika = ord.filter(function (o) { return egna.indexOf(o) < 0; }).length + egna.filter(function (o) { return ord.indexOf(o) < 0; }).length;
      const p = avstand(parseFloat(kwh), c.batteryKwh) + avstand(parseFloat(km), c.rangeKm) + olika * .02;
      if (p < minst) { minst = p; bast = i; }
    });
    return bast;
  }
  // ===== BIL UR LÄNK SLUTAR =====

  const NAMNBYTEN = [
    { ny: "EC40", gammal: "C40 Recharge", gammaltOrd: "C40" },
    { ny: "EX40", gammal: "XC40 Recharge", gammaltOrd: "XC40" }
  ];

  function namnbyteFor(namn) {
    const n = namn || "";
    for (const b of NAMNBYTEN) {
      if (new RegExp("\\b" + b.ny + "\\b", "i").test(n))
        return { notis: "samma bil som " + b.gammal + " — Volvo bytte namn", ocksa: b.gammaltOrd };
      // Bara modellordet, INTE "C40 Recharge": raderna heter "Volvo C40 Single Motor" och
      // "Volvo XC40 Recharge" — ordet Recharge står bara på den ena, och provet fällde den
      // första varianten direkt. Ordgränsen räcker för att hålla isär namnen: \bC40\b matchar
      // inte inuti "EC40", eftersom E är ett ordtecken.
      if (new RegExp("\\b" + b.gammaltOrd + "\\b", "i").test(n))
        return { notis: "heter " + b.ny + " på nyare årsmodeller", ocksa: b.ny };
    }
    return null;
  }

  // ── Modellinjer: samma bilmodell i en grupp, äldst först ────────────────────
  //
  // Regeln är enkel: modellnamnet är FÖRSTA ordet, allt därefter är en variant. "EX30 Cross
  // Country" och "EX30 Single Motor" är samma bil i olika utföranden, inte två modeller, och
  // samma sak gäller "Enyaq Coupe" mot "Enyaq" och "EV4 Fastback" mot "EV4 Hatchback".
  //
  // TVAORDSFAMILJER är undantagen: familjer där ANDRA ordet bär modellen. "Model 3" och
  // "Model Y" är olika bilar, liksom "IONIQ 5" och "IONIQ 9". Listan är inte gissad utan
  // avläst ur databasens 535 namn — jämför Cadillac "LYRIQ 600" och Lotus "Eletre 900", där
  // talet efter modellen är en utrustningsnivå och alltså INTE hör till namnet.
  const TVAORDSFAMILJER = [
    /^Model$/i,     // Tesla Model 3 / S / Y
    /^IONIQ$/i,     // Hyundai IONIQ 3 / 5 / 6 / 9
    /^ATTO$/i,      // BYD ATTO 2 / Atto 3
    /^SEALION$/i,   // BYD SEALION 7
    /^ORA$/i,       // GWM ORA 03 / 07
    /^VF$/i,        // VinFast VF 6 / 8
    /^MIFA$/i,      // Maxus MIFA 9
    /^ID\.$/i,      // "ID. Buzz" och "ID.Buzz" är samma bil — mellanslaget varierar i datan
    // Nedan hittade i samma svep: andra ordet är ett ORD och inte ett tal, men bär ändå
    // modellen. En e-Tourneo Courier är inte en e-Tourneo Custom med annan utrustning.
    /^e-Tourneo$/i, // Ford e-Tourneo Courier / Custom
    /^Proace$/i,    // Toyota Proace Verso / Proace City Verso
    /^AION$/i,      // GAC AION UT / AION V
    /^DS$/i         // DS 3 — märkets övriga modeller heter N°4, N°7 och N°8
  ];

  // Generationsmarkörer, KURERADE. Talen jämförs bara inom en grupp, så det är ordningen
  // mellan dem som betyder något — inte de absoluta värdena.
  //
  // Läst ur NAMNET och inte ur specarna med flit: ett större batteri betyder inte nyare bil.
  // Leaf 40 kWh och Leaf e+ 62 kWh är samma generation, så en sortering på kWh hade påstått
  // en generationsordning som datan inte bär.
  const GENERATIONER = [
    { re: /\bRecharge\b/i,  rank: 1, etikett: "Recharge" },  // Volvos gamla namn på el-XC40/C40
    { re: /\biV\b/i,        rank: 1, etikett: "iV" },        // Škoda tog bort iV vid lyftet 2024
    { re: /\bZE\s?40\b/i,   rank: 3, etikett: "ZE40" },      // Renault Zoe gen 2
    { re: /\bZE\s?50\b/i,   rank: 4, etikett: "ZE50" },      // Renault Zoe gen 3
    { re: /\bHighland\b/i,  rank: 3, etikett: "Highland" },  // Tesla Model 3 2023–
    { re: /\bJuniper\b/i,   rank: 3, etikett: "Juniper" },   // Tesla Model Y 2025–
    { re: /\bNeo\b/i,       rank: 3, etikett: "Neo" },       // Volkswagen ID.3 2026–
    { re: /\bTU20\d{2}\b/i, rank: 3, etikett: "TU2025" }     // Renaults typgodkännandeår
  ];
  const STANDARDRANK = 2;

  // Namnbytena bygger sina egna modellinjer — HÄRLETT ur NAMNBYTEN ovan och inte en andra
  // tabell med samma kunskap. Två tabeller som vet samma sak glider isär vid nästa ändring.
  const LINJENAMN = NAMNBYTEN.map(function (b) {
    return {
      linje: b.gammaltOrd + " / " + b.ny,
      ord: [{ re: new RegExp("\\b" + b.gammaltOrd + "\\b", "i"), rank: 1, namn: b.gammaltOrd },
            { re: new RegExp("\\b" + b.ny + "\\b", "i"),         rank: 3, namn: b.ny }]
    };
  });

  function generationAv(modell) {
    for (const g of GENERATIONER) if (g.re.test(modell)) return { rank: g.rank, etikett: g.etikett };
    return { rank: STANDARDRANK, etikett: "" };
  }

  function linjeAv(modell) {
    for (const l of LINJENAMN) if (l.ord.some(function (o) { return o.re.test(modell); })) return l.linje;
    // (linjenamnet putsas i grupperaModeller: en rubrik "XC40 / EX40" över en lista som
    // bara innehåller XC40 lovar en bil som inte står där.)
    const ord = (modell || "").trim().split(/\s+/);
    const forsta = ord[0] || modell;
    if (ord.length > 1 && TVAORDSFAMILJER.some(function (re) { return re.test(forsta); })) {
      return (forsta + " " + ord[1]).replace(/^ID\.\s+/i, "ID.");
    }
    return forsta;
  }

  function rankAv(modell, linje) {
    const l = LINJENAMN.find(function (x) { return x.linje === linje; });
    if (l) for (const o of l.ord) if (o.re.test(modell)) return o.rank;
    return generationAv(modell).rank;
  }

  /**
   * Grupperar ett märkes bilar i modellinjer, äldst först inom varje grupp.
   *
   * <p>`flera` säger om gruppen är värd en rubrik — en rubrik över en enda rad är brus.
   * `generationer` säger om gruppen rymmer olika generationer, alltså om ordningen har
   * något att berätta. Bara då sätts "äldst först" ut; på en grupp där alla bilar är lika
   * gamla hade den texten varit ett påstående vi inte kan backa upp.
   */
  function grupperaModeller(bilar) {
    const kartan = new Map();
    bilar.forEach(function (b) {
      const linje = linjeAv(b.modell);
      const nyckel = linje.toLowerCase();
      if (!kartan.has(nyckel)) kartan.set(nyckel, { linje: linje, bilar: [] });
      const g = generationAv(b.modell);
      const kopia = Object.assign({}, b, { rank: rankAv(b.modell, linje), gen: g.etikett });
      kartan.get(nyckel).bilar.push(kopia);
    });
    const grupper = Array.from(kartan.values());
    grupper.forEach(function (g) {
      // Äldst först. Inom samma generation: batteriet stigande, sedan namnet — en ordning
      // som går att förklara, till skillnad från den hämtade ordningen som är godtycklig.
      g.bilar.sort(function (a, b) {
        return a.rank - b.rank || (a.kwh || 0) - (b.kwh || 0) || a.modell.localeCompare(b.modell, "sv");
      });
      g.flera = g.bilar.length > 1;
      g.generationer = new Set(g.bilar.map(function (x) { return x.rank; })).size > 1;
      // Rubriken namnger bara de namn som faktiskt förekommer. Volvo har i skrivande stund
      // C40-rader men inga EC40 — rubriken "C40 / EC40" hade utlovat en bil som inte står i
      // listan, och en rubrik som beskriver något annat än sitt innehåll är ett fel.
      const l = LINJENAMN.find(function (x) { return x.linje === g.linje; });
      if (l) {
        const finns = l.ord.filter(function (o) {
          return g.bilar.some(function (b) { return o.re.test(b.modell); });
        });
        if (finns.length) g.linje = finns.map(function (o) { return o.namn; }).join(" / ");
      }
    });
    return grupper.sort(function (a, b) { return a.linje.localeCompare(b.linje, "sv"); });
  }

  // Emblemet är märkets initialer. Riktiga bilmärkesloggor är varumärkesskyddade och finns
  // inte i repot — en monogramplatta i märkets färg ger igenkänningen utan att hämta bilder
  // från någon annans server.
  function emblemText(marke) {
    if (/^[A-ZÅÄÖ&]{2,4}$/.test(marke)) return marke.slice(0, 3);   // BMW, MG, BYD, GWM, NIO
    const ord = marke.split(/[\s-]+/).filter(Boolean);
    if (ord.length > 1) return (ord[0][0] + ord[1][0]).toUpperCase();
    return marke.slice(0, 2).toUpperCase();
  }

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
                    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // ── Riktiga emblem för de märken där det GÅR ────────────────────────────────
  // Nio av de femton största. Filerna ligger i repot och serveras av samma värd som den här
  // filen (ASSETS), alltså ingen hotlinkning till Wikimedia — appen lider redan av kallstarter
  // och ska inte lägga till ett tredjepartsberoende i sidladdningen.
  //
  // Alla nio är PUBLIC DOMAIN på Commons (formen är för enkel för upphovsrätt). Commons märker
  // dem samtidigt "trademarked": det är varumärket, inte licensen, och att visa märket intill
  // just den bilen är den beskrivande användning varje bilsajt gör.
  //
  // Peugeot, Hyundai, Porsche med flera kom 2026-12-25 ur Simple Icons, som är CC0. Dit hör
  // INTE Alfa Romeo, Jaguar och Land Rover: samlingen tog bort dem när tillståndet inte gick
  // att bekräfta. Abarth, Dodge, Lancia, Leapmotor, Maxus, XPENG och Zeekr är public domain på
  // Wikimedia Commons, alla utom Lancia och Maxus beskurna till symbolen, för i 24 px blir bokstäverna mos.
  // Märken utan emblem behåller monogrammet, som har samma mått, så rutnätet blir jämnt ändå.
  const MARKESEMBLEM = {
    "Mercedes-Benz": "mercedes", "Volkswagen": "volkswagen", "BMW": "bmw", "Škoda": "skoda",
    "Ford": "ford", "MG": "mg", "Audi": "audi", "Smart": "smart", "Tesla": "tesla",
    "Citroën": "citroen", "Kia": "kia", "Volvo": "volvo", "Toyota": "toyota",
    "Renault": "renault", "Opel": "opel", "BYD": "byd", "CUPRA": "cupra", "Mini": "mini",
    "NIO": "nio", "Polestar": "polestar", "Subaru": "subaru", "Alpine": "alpine",
    "Geely": "geely", "Jeep": "jeep", "KGM": "kgm", "VinFast": "vinfast", "Fiat": "fiat",
    "Dacia": "dacia", "Honda": "honda", "JAC": "jac", "Mitsubishi": "mitsubishi",
    "Rolls-Royce": "rollsroyce",  "Lexus": "lexus", 
     "GWM": "gwm",  
      "Nissan": "nissan", "Mazda": "mazda", "Suzuki": "suzuki",
       
    "Peugeot": "peugeot", "Hyundai": "hyundai", "Porsche": "porsche", "SEAT": "seat",
    "DS": "ds", "DS Automobiles": "ds", "Cadillac": "cadillac", "Maserati": "maserati",
    "Lucid": "lucid", "Saab": "saab", "Bentley": "bentley", "Ferrari": "ferrari",
    "Chevrolet": "chevrolet", "Chrysler": "chrysler", "Infiniti": "infiniti",
    "Lamborghini": "lamborghini", "Aston Martin": "astonmartin",
    "Dodge": "dodge", "Leapmotor": "leapmotor", "Maxus": "maxus", "XPENG": "xpeng", "Zeekr": "zeekr",
    "Abarth": "abarth", "Lancia": "lancia",
    "Mercedes": "mercedes"
  };

  /**
   * Emblemplattan för ett märke — bild när vi har en, monogram annars.
   *
   * <p>Bildplattan är VIT. Kontaktarket avgjorde det: på den mörka plattan är Mercedes-stjärnan,
   * VW-ringen, Audi-ringarna och Fords ovala mörkblå nästan osynliga, eftersom de är gjorda för
   * att ligga på ljus botten. Vit platta är dessutom vad varje bilsajt gör, av samma skäl.
   */
  function emblemHtml(marke, extraKlass) {
    const slug = MARKESEMBLEM[marke];
    const klass = "ev-picker-emblem" + (extraKlass ? " " + extraKlass : "");
    if (slug) {
      return '<span class="' + klass + ' ev-picker-emblem-bild">'
        + '<img src="' + ASSETS + '/ev-emblem/' + slug + '.svg" alt="" loading="lazy"></span>';
    }
    return '<span class="' + klass + '" style="--emblem:' + markesfarg(marke) + '">'
      + esc(emblemText(marke)) + '</span>';
  }

  function skapaMarkesvaljare() {
    const sel = document.getElementById("ev-car-select");
    if (!sel) return null;
    sel.style.display = "none";

    const rot = document.createElement("div");
    rot.className = "ev-picker";
    rot.innerHTML =
      '<button type="button" class="ev-picker-trigger" aria-haspopup="listbox" aria-expanded="false">' +
        '<span class="ev-picker-emblem ev-picker-emblem-tom">⚡</span>' +
        '<span class="ev-picker-text">Välj bilmärke…</span>' +
        '<span class="ev-picker-chevron">▾</span>' +
      '</button>' +
      '<div class="ev-picker-panel" hidden>' +
        '<input type="text" class="ev-picker-search" placeholder="Sök märke eller modell…" autocomplete="off">' +
        '<div class="ev-picker-steps">' +
          '<div class="ev-picker-step ev-picker-brands"></div>' +
          '<div class="ev-picker-step ev-picker-models"></div>' +
        '</div>' +
      '</div>';
    sel.parentNode.insertBefore(rot, sel.nextSibling);

    const trigger = rot.querySelector(".ev-picker-trigger");
    const panel   = rot.querySelector(".ev-picker-panel");
    const steps   = rot.querySelector(".ev-picker-steps");
    const sok     = rot.querySelector(".ev-picker-search");
    const brands  = rot.querySelector(".ev-picker-brands");
    const models  = rot.querySelector(".ev-picker-models");

    let bilar = [];
    let marken = [];            // [{ marke, bilar: [{ index, namn, modell, spec }] }]
    let aktivtMarke = null;
    let laddar = true;

    function stang() {
      panel.hidden = true;
      rot.classList.remove("ev-picker-open");
      trigger.setAttribute("aria-expanded", "false");
    }
    // Väntetexten på avtryckaren. Bor här och inte bara i det returnerade objektet, eftersom
    // BÅDA vägarna behöver den: kallstartstimern utifrån, och ett klick medan bilarna hämtas.
    function visaVantetext() {
      trigger.querySelector(".ev-picker-text").textContent =
        "Tjänsten startar — bilarna dyker upp strax…";
      // Klassen bär hela väntelaget (snurran, svepet, skimret). Den sitter på ROTEN och
      // inte på avtryckaren, eftersom valj() byter ut avtryckarens innehåll — en klass
      // satt där hade följt med i tvätten.
      rot.classList.add("ev-picker-vantar");
    }
    // Väntan har exakt ETT slut, och båda utgångarna nedan går igenom den här: texten och
    // rörelsen ska aldrig kunna sluta på olika ställen.
    function slutaVanta() {
      rot.classList.remove("ev-picker-vantar");
    }

    function oppna() {
      // Ett klick medan bilarna hämtas ska SÄGA det. Att bara returnera gjorde knappen död
      // utan förklaring, och det var precis så felet visade sig för användaren: "trycker på
      // välj bilmärke, ingenting händer".
      if (laddar) { visaVantetext(); return; }
      panel.hidden = false;
      rot.classList.add("ev-picker-open");
      trigger.setAttribute("aria-expanded", "true");
      sok.value = "";
      aktivtMarke = null;
      // Är en bil redan vald öppnar väljaren på DESS märke, med raden mitt i listan — den
      // som öppnar igen vill oftast byta till en syskonmodell, inte börja om från A.
      const vald = valdBil();
      if (vald) {
        ritaMarken("");
        ritaModeller(vald.marke, "");
        visaSteg(2);
        setTimeout(function () { scrollaTillVald(models, ".ev-picker-model-vald"); }, 20);
      } else {
        ritaMarken("");
        visaSteg(1);
      }
      // Fokus först när panelen målats, annars scrollar mobilen till fel läge
      setTimeout(function () { sok.focus({ preventScroll: true }); }, 30);
    }
    /** Den bil som är vald i selecten (sanningen), med märket som det står i rutnätet. */
    function valdBil() {
      const i = parseInt(sel.value, 10);
      if (isNaN(i) || !bilar[i]) return null;
      const nyckel = markeAv(bilar[i].name).toLowerCase();
      const grupp = marken.find(function (m) { return m.marke.toLowerCase() === nyckel; });
      return grupp ? { index: i, marke: grupp.marke } : null;
    }
    /** Lägger den markerade raden mitt i sin scrollruta (steget har egen scroll). */
    function scrollaTillVald(steg, valjare) {
      const rad = steg.querySelector(valjare);
      if (!rad || steg.clientHeight === 0) return;
      const r = rad.getBoundingClientRect(), w = steg.getBoundingClientRect();
      steg.scrollTop += (r.top - w.top) - (steg.clientHeight - r.height) / 2;
    }
    function visaSteg(n) {
      steps.classList.toggle("ev-picker-at-models", n === 2);
    }

    function ritaMarken(filter) {
      const f = (filter || "").trim().toLowerCase();
      // EN bokstav betyder "hoppa till bokstaven" — märken som BÖRJAR på den, inget annat.
      // Uppmätt i harnessen: med samma delsträngsregel som för längre sökningar gav "T"
      // 48 av 63 märken, eftersom nästan varje märke har ett t någonstans i sina modellnamn.
      // Det är raka motsatsen till vad ett bokstavstryck ska göra.
      //
      // Från två tecken och uppåt matchar filtret märket ELLER någon av dess modeller:
      // skriver man "enyaq" ska Škoda stå kvar, annars ser det ut som att bilen inte finns.
      const traffar = marken.filter(function (m) {
        if (!f) return true;
        const namn = m.marke.toLowerCase();
        if (f.length === 1) return namn.charAt(0) === f;
        return namn.indexOf(f) !== -1
            || m.bilar.some(function (b) { return b.sok.indexOf(f) !== -1; });
      });
      if (!traffar.length) {
        brands.innerHTML = '<div class="ev-picker-tom">Ingen bil matchar “' + esc(f) + '”.</div>';
        return;
      }
      const valdMarke = (valdBil() || {}).marke;
      brands.innerHTML = '<div class="ev-picker-grid">' + traffar.map(function (m) {
        const ar = m.marke === valdMarke;
        return '<button type="button" class="ev-picker-brand' + (ar ? ' ev-picker-brand-vald' : '') + '" data-marke="' + esc(m.marke) + '"'
          + (ar ? ' title="Bilen du valt är en ' + esc(m.marke) + '"' : '') + '>' +
          emblemHtml(m.marke) +
          // Texten i en egen kolumn: som syskon till emblemet i samma flexrad hamnade namn
          // och antal bredvid varandra, och "Alfa Romeo" och "Citroën" bröt då över två rader
          // med antalet hängande i luften.
          '<span class="ev-picker-brand-txt">' +
            '<span class="ev-picker-brand-name">' + esc(m.marke) + '</span>' +
            '<span class="ev-picker-brand-count">' + m.bilar.length + (m.bilar.length === 1 ? ' modell' : ' modeller') + '</span>' +
          '</span>' +
        '</button>';
      }).join("") + '</div>';
    }

    function ritaModeller(marke, filter) {
      const grupp = marken.find(function (m) { return m.marke === marke; });
      if (!grupp) return;
      aktivtMarke = marke;
      const f = (filter || "").trim().toLowerCase();
      const lista = grupp.bilar.filter(function (b) { return !f || b.sok.indexOf(f) !== -1; });
      models.innerHTML =
        '<div class="ev-picker-back-row">' +
          '<button type="button" class="ev-picker-back">‹ Alla märken</button>' +
          emblemHtml(marke, "ev-picker-emblem-sm") +
          '<span class="ev-picker-brand-head">' + esc(marke) + '</span>' +
        '</div>' +
        '<div class="ev-picker-model-legend">Räckvidden är <b>verklig</b> — WLTP minus 15 %, samma avdrag som resten av appen.</div>' +
        grupperaModeller(lista).map(function (g) {
          // Rubrik bara när gruppen rymmer mer än en bil — en rubrik över en enda rad säger
          // ingenting som raden inte redan säger.
          const rubrik = g.flera
            ? '<div class="ev-picker-group-head">' +
                '<span class="ev-picker-group-namn">' + esc(g.linje) + '</span>' +
                '<span class="ev-picker-group-antal">' + g.bilar.length + ' versioner</span>' +
                (g.generationer ? '<span class="ev-picker-group-gen">äldst först</span>' : '') +
              '</div>'
            : '';
          return '<div class="ev-picker-model-group">' + rubrik + byggRader(g) + '</div>';
        }).join("") +
      '</div>';

      function byggRader(g) {
        return '<div class="ev-picker-model-list">' + g.bilar.map(function (b) {
          // Saknas talet sägs det rakt ut. En rad som bara tappar milen ser identisk ut med
          // en bil som inte finns i datan, och då låter felet som ett designval.
          const mil = b.mil
            ? '<span class="ev-picker-model-milbox">~' + b.mil + ' mil<small>verklig</small></span>'
            : '<span class="ev-picker-model-milbox ev-picker-model-saknas">räckvidd<br>saknas</span>';
          const arVald = String(b.index) === sel.value;
          return '<button type="button" class="ev-picker-model' + (arVald ? ' ev-picker-model-vald' : '') + '" data-index="' + b.index + '"'
            + (arVald ? ' aria-current="true"' : '') + '>' +
            // Inget generationsmärke på raden. Etiketten hämtas ur NAMNET ("Recharge",
            // "iV", "Highland"), så ett märke bredvid hade upprepat ord för ord vad raden
            // redan säger — "XC40 Recharge" följt av chippet "Recharge". Ordningen och
            // gruppens "äldst först" bär informationen i stället.
            '<span class="ev-picker-model-main">' +
              '<span class="ev-picker-model-name">' + esc(b.modell) + (arVald ? '<span class="ev-picker-din">Vald</span>' : '') + '</span>' +
              '<span class="ev-picker-model-ladd">' + (b.batteri ? esc(b.batteri) + ' · ' : '') + esc(b.ladd) + '</span>' +
              (b.notis ? '<span class="ev-picker-model-alias">' + esc(b.notis) + '</span>' : '') +
            '</span>' +
            mil +
          '</button>';
        }).join("") + '</div>';
      }
    }

    // Klicken tas emot på panelen i stället för på varje knapp: rutnätet ritas om vid varje
    // tangenttryckning, och lyssnare per knapp hade behövt sättas om lika ofta.
    panel.addEventListener("click", function (e) {
      const brandBtn = e.target.closest(".ev-picker-brand");
      if (brandBtn) { sok.value = ""; ritaModeller(brandBtn.dataset.marke, ""); visaSteg(2); sok.focus({ preventScroll: true }); return; }
      if (e.target.closest(".ev-picker-back")) {
        sok.value = ""; aktivtMarke = null; ritaMarken(""); visaSteg(1);
        setTimeout(function () { scrollaTillVald(brands, ".ev-picker-brand-vald"); }, 20);
        return;
      }
      const modelBtn = e.target.closest(".ev-picker-model");
      if (modelBtn) { valj(parseInt(modelBtn.dataset.index, 10)); stang(); }
    });

    sok.addEventListener("input", function () {
      // Söker man medan ett märke är öppet filtreras det märkets modeller. Blir sökningen
      // tom igen backar vi ut till rutnätet — annars sitter man fast i ett märke.
      if (aktivtMarke && steps.classList.contains("ev-picker-at-models")) {
        if (!this.value.trim()) { aktivtMarke = null; ritaMarken(""); visaSteg(1); return; }
        ritaModeller(aktivtMarke, this.value);
        return;
      }
      ritaMarken(this.value);
    });

    sok.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { stang(); trigger.focus(); return; }
      if (e.key !== "Enter") return;
      e.preventDefault();
      // Enter när bara ett märke är kvar öppnar det direkt — "tesla" + Enter är hela vägen
      // fram utan att lyfta handen från tangentbordet.
      if (!steps.classList.contains("ev-picker-at-models")) {
        const kvar = brands.querySelectorAll(".ev-picker-brand");
        if (kvar.length === 1) { this.value = ""; ritaModeller(kvar[0].dataset.marke, ""); visaSteg(2); }
        return;
      }
      const enda = models.querySelectorAll(".ev-picker-model");
      if (enda.length === 1) { valj(parseInt(enda[0].dataset.index, 10)); stang(); }
    });

    trigger.addEventListener("click", function () { if (panel.hidden) oppna(); else stang(); });
    document.addEventListener("click", function (e) {
      if (!panel.hidden && !rot.contains(e.target)) stang();
    });

    // Selecten är sanningen: allt nedanför lyssnar på DEN, och det gör väljarens knapp också.
    // Då syns rätt bil även när valet kommer från fliken Bästa elbilarna.
    function valj(index) {
      if (isNaN(index) || !bilar[index]) return;
      sel.value = String(index);
      sel.dispatchEvent(new Event("change"));
    }
    sel.addEventListener("change", function () {
      const bil = bilar[parseInt(sel.value, 10)];
      if (!bil) return;
      const marke = markeAv(bil.name);
      trigger.innerHTML =
        emblemHtml(marke) +
        '<span class="ev-picker-text ev-picker-vald">' +
          '<span class="ev-picker-vald-namn">' + esc(bil.name) + '</span>' +
          '<span class="ev-picker-vald-sub">' +
            (verkligaMil(bil.rangeKm) ? '<b>~' + verkligaMil(bil.rangeKm) + ' mil</b> verklig · ' : '') +
            (bil.batteryKwh ? (Number.isInteger(bil.batteryKwh) ? bil.batteryKwh : bil.batteryKwh.toFixed(1)) + ' kWh · ' : '') +
            (bil.maxDcKw ? 'DC ' + bil.maxDcKw + ' kW' : 'ingen snabbladdning') +
          '</span>' +
        '</span>' +
        '<span class="ev-picker-chevron">▾</span>';
    });

    return {
      fyll: function (cars) {
        bilar = cars;
        laddar = false;
        // Nyckeln är SKIFTLÄGESFÄLLD och visningsnamnet den stavning som förekommer flest
        // gånger. De 58 rader som lades till 2026-08-28 stavade två märken annorlunda än de
        // gamla, och rutnätet visade dem som skilda märken: "Cupra 1 modell" bredvid
        // "CUPRA 9 modeller", "Xpeng 1" bredvid "XPENG 12". Ett märke får aldrig stå två gånger.
        const karta = new Map();
        const stavningar = new Map();   // nyckel -> Map(stavning -> antal)
        cars.forEach(function (c, i) {
          const marke = markeAv(c.name);
          const nyckel = marke.toLowerCase();
          if (!stavningar.has(nyckel)) stavningar.set(nyckel, new Map());
          const r = stavningar.get(nyckel);
          r.set(marke, (r.get(marke) || 0) + 1);
          if (!karta.has(nyckel)) karta.set(nyckel, []);
          const bat = c.batteryKwh
            ? (Number.isInteger(c.batteryKwh) ? c.batteryKwh : c.batteryKwh.toFixed(1)) + " kWh" : "";
          // Verklig räckvidd på VARJE rad, inte WLTP: WLTP-talet är det man blir besviken
          // på, och samma 15 %-avdrag används redan i "Din elbil" och i laddkalkylen.
          // Samma funktion som där — inte en fjärde kopia av 0.85.
          const mil = verkligaMil(c.rangeKm);
          const byte = namnbyteFor(c.name);
          karta.get(nyckel).push({
            index: i, namn: c.name, modell: modellAv(c.name, marke),
            mil: mil, batteri: bat,
            // Talet och inte strängen: sorteringen inom en grupp jämför kWh, och "77 kWh"
            // sorterar som text före "8 kWh".
            kwh: c.batteryKwh || 0,
            // Tre bilar (Zoe 22, Zoe ZE40, R5 40 kWh 95 hk) har maxDcKw 0. "DC 0 kW" läste
            // som en mätning som gått fel; de kan helt enkelt inte snabbladdas, och det är
            // en sak man vill veta INNAN man väljer bilen.
            ladd: "AC " + String(c.maxAcKw).replace(".", ",") + " kW · " + (c.maxDcKw ? "DC " + c.maxDcKw + " kW" : "ingen snabbladdning"),
            notis: byte ? byte.notis : "",
            // Söktexten bär BÅDA namnen: den som letar "XC40" ska hitta EX40 och tvärtom.
            sok: (c.name + " " + (byte ? byte.ocksa : "")).toLowerCase()
          });
        });
        // localeCompare med "sv": utan den hamnar Škoda efter Zeekr och firefly allra sist.
        marken = Array.from(karta).map(function (par) {
          const vanligast = Array.from(stavningar.get(par[0]))
            .sort(function (a, b) { return b[1] - a[1]; })[0][0];
          return { marke: vanligast, bilar: par[1] };
        }).sort(function (a, b) { return a.marke.localeCompare(b.marke, "sv"); });
        slutaVanta();
        trigger.querySelector(".ev-picker-text").textContent = "Välj bilmärke…";
        trigger.classList.add("ev-picker-klar");
      },
      vantar: visaVantetext,
      fel: function () {
        laddar = true;
        // Snurran måste bort HÄR också: ett besked om att hämtningen misslyckats som
        // fortsätter snurra säger två motsatta saker samtidigt.
        slutaVanta();
        trigger.querySelector(".ev-picker-text").textContent = "Kunde inte hämta bilar";
      }
    };
  }

  const markesvaljare = skapaMarkesvaljare();

  // Begagnatpriset från Blocket för alla bilar (genomsnitt, minst 3 annonser), till
  // jämförelsetabellerna. Kommer det efter att resultaten ritats ritas de om en gång.
  fetch(API + "/api/car-market/begagnat")
    .then(r => r.ok ? r.json() : null)
    .then(d => {
      if (!d || !d.bilar) return;
      state.begPris = d;
      renderTipsOnly();
    })
    .catch(() => {});

  fetch(API + "/api/cars")
    .then(r => r.json())
    .then(cars => {
      state.cars = cars;
      renderTipsOnly();
      clearTimeout(bilVantetimer);
      const sel = document.getElementById("ev-car-select");
      if (aterstallBilText) { aterstallBilText(); aterstallBilText = null; }
      cars.forEach((c, i) => {
        const o = document.createElement("option");
        const bat = c.batteryKwh ? (Number.isInteger(c.batteryKwh) ? c.batteryKwh : c.batteryKwh.toFixed(1)) + ' kWh · ' : '';
        const mil = verkligaMil(c.rangeKm);
        const dc  = c.maxDcKw ? `DC ${c.maxDcKw} kW` : 'ingen snabbladdning';
        o.value = i; o.textContent = `${c.name}  (${mil ? `~${mil} mil verklig · ` : ''}${bat}AC ${String(c.maxAcKw).replace(".", ",")} kW · ${dc})`;
        sel.appendChild(o);
      });
      if (markesvaljare) markesvaljare.fyll(cars);
      evDataKlar();
      const lank = new URLSearchParams(location.search);
      const lankMil = parseInt(lank.get("mil"), 10), milFalt = document.getElementById("ev-daily-mil");
      if (lankMil >= 50 && lankMil <= 10000 && milFalt) milFalt.value = lankMil;
      const fran = state.carIndex === null ? evBilUrLank(cars, lank.get("bil"), lank.get("kwh"), lank.get("km")) : -1;
      if (fran >= 0) { sel.value = String(fran); sel.dispatchEvent(new Event("change", { bubbles: true })); }
    })
    .catch(() => {
      clearTimeout(bilVantetimer);
      document.getElementById("ev-car-select").innerHTML = "<option>Kunde inte hämta bilar</option>";
      if (markesvaljare) markesvaljare.fel();
      evDataKlar();
    });

  // Vroom: manadens tio mest registrerade elbilar plus manadens nyheter ur pressrummet.
  // Tva anrop och inte ett: topplistan och nyheterna har olika kallor och olika livslangd,
  // och en sammanslagen endpoint hade betytt att ett dott floede tog med sig det andra.
  // Bada ar fail-soft — utan svar ritas ingen Vroom-flik alls.
  fetch(API + "/api/vroom-top-cars")
    .then(r => r.json())
    .then(d => { if (d && Array.isArray(d.bilar) && d.bilar.length) state.vroomTopp = d; })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  fetch(API + "/api/vroom-news")
    .then(r => r.json())
    .then(d => { if (d && Array.isArray(d.nyheter) && d.nyheter.length) state.vroomNyheter = d; })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  // Bästa elbilarna just nu. Vilka bilar och vem som testat dem; siffrorna tas ur /api/cars.
  fetch(CARADVICE + "/api/basta-elbilar")
    .then(r => r.ok ? r.json() : null)
    .then(d => { if (d && Array.isArray(d.bilar) && d.bilar.length) { state.basta = d; renderTipsOnly(); } })
    .catch(() => {});

  // Dagens elbilsnyheter ur motorpressen. Från CarAdvice, som är vaken och läser dem varje timme.
  fetch(CARADVICE + "/api/elbilsnyheter")
    .then(r => (r.ok ? r.json() : null))
    .then(d => { if (d && Array.isArray(d.nyheter) && d.nyheter.length) state.elbilsnyheter = d.nyheter; })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  // Videoväggen: de senaste klippen från svenska bilkanaler. Fail-soft
  // som Vroom — utan svar ritas ingen videoflik.
  fetch(API + "/api/bilvideor")
    .then(r => r.json())
    .then(d => { if (d && Array.isArray(d.videor) && d.videor.length) state.bilvideor = d; })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  // Carlas Elbilsindex ur pressrummet (2026-09-27). Förut klistrades siffrorna in för hand
  // en gång i månaden, eftersom carla.se står bakom en bot-vägg; pressflödet är öppet.
  fetch(API + "/api/carla-index")
    .then(r => (r.status === 200 ? r.json() : null))
    .then(d => { if (d && d.manad) state.carla = d; })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  fetch(API + "/api/ev-sales-rank")
    .then(r => r.json())
    .then(rows => { if (Array.isArray(rows)) state.evSalesRank = rows; })
    .catch(() => {})
    // Rita om tipsen när försäljningstoppen hunnit hem, så den dynamiska raden kommer med.
    // renderTipsOnly avstår själv om en sökning redan hunnit rendera.
    .finally(() => renderTipsOnly());

  // Laddpriset ur vår EGEN operatörstabell. Hämtas utan position med flit: då svarar
  // backenden med riksgenomsnittet plus tabellens ytterligheter, vilket är precis vad
  // faktaraden jämför. Med position hade svaret handlat om närmaste stolpe i stället.
  fetch(API + "/api/charging-price")
    .then(r => r.json())
    .then(d => { if (d && d.eurSek > 0) EUR_SEK = d.eurSek; if (d && d.cheapest && d.priciest) state.laddpriser = d; })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  // Nätverkens abonnemang (Recharge Move m.fl.) ur CarAdvice nattrutin, för laddförslagen.
  fetch(CARADVICE + "/api/laddpriser")
    .then(r => r.ok ? r.json() : null)
    .then(d => { if (d && Array.isArray(d.priser)) { state.natverkspriser = d.priser; if (state.lastData) renderStationer(); } })
    .catch(() => {});

  fetch(BILRESA_API + "/api/electricity-price?zone=alla")
    .then(r => (r.ok ? r.json() : null))
    .then(d => { if (d && Array.isArray(d.zones) && d.zones.length >= 2) { state.elzoner = d.zones; evElprisRemsa(); } })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  // Energiskatt och rörlig nätavgift för hemmapriset, belagda av CarAdvices nattrutin.
  // Svarar den inte räknar remsan på reservkonstanterna i prislogiken.
  fetch(CARADVICE + "/api/elkostnad")
    .then(r => (r.ok ? r.json() : null))
    .then(d => {
      if (d && isFinite(d.energiskattOre) && isFinite(d.elnatRorligOre)
          && d.energiskattOre >= 20 && d.energiskattOre <= 80 && d.elnatRorligOre >= 5 && d.elnatRorligOre <= 100) {
        state.elkostnad = { skattKr: d.energiskattOre / 100, elnatKr: d.elnatRorligOre / 100, kontrollerad: d.kontrollerad || '' };
        evElprisRemsa();
      }
    })
    .catch(() => {});

  // Värdetappslistan: nypris ur Kvdbils artikel, medianpriset räknat på Blocket varje vecka.
  // Tom före första synken — då visas varken fyndtabellen eller faktaraden.
  fetch(API + "/api/value-retention")
    .then(r => r.json())
    .then(d => {
      if (d && Array.isArray(d.modeller)) {
        state.valueRetention = d.modeller;
        state.valueRetentionKalla = d.nyprisKalla || "";
      }
    })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  // Laddtipsen ur CarAdvice-insikterna, skrivna av nattrutinen (2026-09-27). Förut låg de
  // handskrivna i staticFacts nedan och fylldes på för hand. Hämtas från CarAdvice och inte från
  // API: det är CarAdvice som äger insikterna, och den tjänsten är vaken.
  fetch(CARADVICE + "/api/laddtips")
    .then(r => (r.ok ? r.json() : null))
    .then(d => { if (d && Array.isArray(d.tips)) state.laddtips = d.tips; })
    .catch(() => {})
    .finally(() => renderTipsOnly());

  // Tipsen syns direkt, utan bil och utan position. Väntar vi på användaren möts hen av en
  // tom yta, och de statiska fakta är läsvärda i sig.
  renderTipsOnly();

  document.getElementById("ev-car-select").addEventListener("change", function () {
    const idx = parseInt(this.value);
    state.carIndex = isNaN(idx) ? null : idx;
    state.laddSatt = null;
    // Väljer man bil medan man läser det allmänna vill man se den bilen.
    if (!evArMin(state.hubbAmne)) state.hubbAmne = null;
    evGlomRutt();
    renderSpecs();
    // Stationerna gällde den förra bilen. De söks om när man väljer Planera rutt.
    state.lastData = state.lastCalc = state.sokNyckel = null;
    renderStationer();
    renderTipsOnly();
  });

  function renderSpecs() {
    const box = document.getElementById("ev-specs");
    if (state.carIndex === null) { box.style.display = "none"; renderChargingNotice(false); return; }
    const c = state.cars[state.carIndex];
    const rangeMil  = c.rangeKm ? Math.round(c.rangeKm / 10) : null;
    const realMil   = verkligaMil(c.rangeKm);
    const freqBadge = chargingFreqBadge(rangeMil);
    // Databasens pris är ett europeiskt listpris i euro, omräknat — därför "ca" och "EU". Det
    // visas bara tills Blockets svenska priser kommit, se laddaMarknadspris nedan.
    const priceStr  = c.priceKr ? `ca ${(c.priceKr / 1000).toFixed(0)} tkr ny (EU-listpris)` : null;
    // TRE RADER, inte en radbrytande. Allt låg förut i samma flexrad, och radbrytningen
    // hamnade där bredden råkade ta slut — mellan "mil WLTP" och "mil verklig" på en smal
    // skärm, eller mitt i kontakttyperna. Läsaren fick alltså gruppera själv, och grupperna
    // finns: hur bilen laddar, hur långt den går, vad den kostar.
    //
    // Ordningen är inte alfabetisk utan efter vad appen handlar om: LADDNING först (effekt,
    // kontakter och hur ofta man måste ladda hör ihop — det är samma fråga), sedan räckvidd,
    // sist pris. Ikonerna är där för att hitta rätt rad utan att läsa.
    // "grid" och inte "flex": inline-stilen används som visa/göm-knapp här, och den slår all
    // CSS — sattes den till flex vann den över radrutnätet nedan.
    box.style.display = "grid";
    box.classList.add("ev-specs-rader");
    const laddrad = [
      `<span class="ev-spec-badge badge-ac" title="Toppeffekt från laddbox. Taket sitter i bilens ombordladdare – en kraftigare laddbox ger ändå inte mer än så här mycket.">🏠 AC max ${String(c.maxAcKw).replace(".", ",")} kW</span>`,
      `<span class="ev-spec-badge badge-dc" title="Toppeffekt vid publik snabbladdare. Verklig effekt beror på batteriets temperatur och laddnivå, och på vad stolpen klarar.">⚡ DC max ${c.maxDcKw} kW</span>`,
      ...c.connectors.map(t => `<span class="ev-spec-badge badge-con">🔌 ${conLabel(t)}</span>`),
      freqBadge ? `<span class="ev-spec-badge badge-freq">${freqBadge}</span>` : ""
    ].filter(Boolean).join("");

    // Rubrik till vänster om varje rad. Badgesarna säger redan "AC max" och "mil WLTP", men
    // rubriken svarar på en annan fråga: vad den HÄR raden handlar om. Utan den måste man läsa
    // innehållet för att förstå varför tre rader står under varandra.
    const rader = [["Laddning", laddrad]];
    // Måttband och inte vägemoji: 🛣️ renderar som en liten landskapsbild i Chrome och läste
    // som ett trasigt ikonplacehold, medan 📏 säger "avstånd" och håller sig läsbar i 12 px.
    if (rangeMil) rader.push(["Räckvidd",
      `<span class="ev-spec-badge badge-range">📏 ~${rangeMil} mil WLTP · ~${realMil} mil verklig</span>`]);
    // Prisraden finns alltid, så att Blockets priser har en plats att landa på även för en bil
    // som saknar pris i databasen.
    rader.push(["Pris", priceStr
      ? `<span class="ev-spec-badge badge-price">💰 ${priceStr}</span>`
      : `<span class="ev-spec-badge badge-price">💰 Hämtar priser från Blocket…</span>`]);
    box.innerHTML = rader.map(function (r, i) {
      const id = i === rader.length - 1 ? ' id="ev-spec-pris"' : "";
      return `<span class="ev-spec-rubrik">${r[0]}</span><div class="ev-spec-row"${id}>${r[1]}</div>`;
    }).join("");
    renderChargingNotice(true);
    laddaMarknadspris(c, state.carIndex);
  }

  /**
   * Svenska priser från Blocket för den valda bilen: ny hos handlare och begagnad.
   *
   * Ersätter EU-priset i prisraden när svaret kommit. Gäller modellen i alla versioner
   * ("Volvo EX30"), för Blockets versionstext är fritext som handlarna skriver som de vill.
   * Byter användaren bil innan svaret kommit kastas det, annars hade fel bils pris hamnat
   * under den nya bilens specar.
   */
  function laddaMarknadspris(car, carIndex) {
    fetch(API + "/api/car-market?car=" + encodeURIComponent(car.name))
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (state.carIndex !== carIndex) return;
        const rad = document.getElementById("ev-spec-pris");
        if (!rad) return;
        const tkr = kr => Math.round(kr / 1000).toLocaleString("sv-SE") + " tkr";
        const delar = [];
        if (d && d.ny && d.ny.antal > 0) {
          delar.push(`<span class="ev-spec-badge badge-price" title="Nya bilar till salu hos handlare på Blocket idag. Median ${tkr(d.ny.medianKr)} bland ${d.ny.antal} annonser.">🆕 Ny från ${tkr(d.ny.billigastKr)}</span>`);
        }
        // Versionens begagnatsnitt ur veckosynken går före modellens: samma tal som tabellerna.
        const egen = state.begPris && state.begPris.bilar && state.begPris.bilar[car.name];
        if (egen && egen.niva === 'version') {
          const ar = egen.arsFran ? (egen.arsFran === egen.arsTill ? ` · ${egen.arsFran}` : ` · ${egen.arsFran}–${egen.arsTill}`) : "";
          delar.push(`<span class="ev-spec-badge badge-price" title="Genomsnittspris för begagnade av just den här versionen på Blocket, högst 15 000 mil (median ${tkr(egen.medianKr)}). Uppdateras varje vecka.">🔁 Begagnad snitt ~${tkr(egen.snittKr)} (${egen.antal} st${ar})</span>`);
        } else if (d && d.begagnad && d.begagnad.antal > 0) {
          const ar = d.begagnad.arsmodellFran
            ? (d.begagnad.arsmodellFran === d.begagnad.arsmodellTill
                ? ` · ${d.begagnad.arsmodellFran}`
                : ` · ${d.begagnad.arsmodellFran}–${d.begagnad.arsmodellTill}`)
            : "";
          delar.push(`<span class="ev-spec-badge badge-price" title="Genomsnittspris för begagnade till salu på Blocket idag, högst 15 000 mil. Median ${tkr(d.begagnad.medianKr)}, billigaste ${tkr(d.begagnad.billigastKr)}.">🔁 Begagnad snitt ~${tkr(d.begagnad.snittKr || d.begagnad.medianKr)} (${d.begagnad.antal} st${ar})</span>`);
        }
        if (delar.length) {
          rad.innerHTML = delar.join("") + `<span class="ev-spec-badge badge-con" title="${esc(d.kalla || "Blocket")}">Källa: Blocket</span>`;
        } else if (!car.priceKr) {
          rad.innerHTML = `<span class="ev-spec-badge badge-price">💰 Inga annonser på Blocket just nu</span>`;
        }
        // Inga Blocket-träffar men ett EU-pris: det står kvar som det är.
      })
      .catch(() => {
        if (state.carIndex !== carIndex || car.priceKr) return;
        const rad = document.getElementById("ev-spec-pris");
        if (rad) rad.innerHTML = `<span class="ev-spec-badge badge-price">💰 Pris saknas</span>`;
      });
  }

  /**
   * Utfallbar forklaring av AC max / DC max, portad fran CarAdvice (car-advice-main.js
   * ca-charging-notice). Talen har alltid statt i badgesarna men aldrig forklarats, och en
   * anvandare som inte vet vad de betyder kan inte anvanda dem for att valja bil.
   *
   * Inbyggd <details> och ingen list-style:none - den inbyggda triangeln ar det enda som
   * visar att rutan gar att falla ut, och den vander sig sjalv nar den oppnas. Stangd som
   * default: den som redan vet ska inte behova scrolla forbi en textvagg varje gang.
   */
  function renderChargingNotice(show) {
    const id = "ev-charging-notice";
    const existing = document.getElementById(id);
    if (!show) { if (existing) existing.parentNode.removeChild(existing); return; }
    if (existing) return;

    const box = document.getElementById("ev-specs");
    if (!box || !box.parentNode) return;

    const el = document.createElement("details");
    el.id = id;
    el.setAttribute("style", "margin:12px 0 0;padding:10px 14px;background:rgba(56,189,248,.06);" +
      "border:1px solid rgba(56,189,248,.28);border-radius:10px;font-size:.82rem;line-height:1.55;" +
      "color:rgba(255,255,255,.78)");
    el.innerHTML =
      '<summary style="cursor:pointer;color:#38bdf8;font-weight:600">' +
        '&#x26A1; Vad betyder DC max och AC max?</summary>' +
      '<div style="margin-top:10px">' +
        '<strong style="color:rgba(255,255,255,.92)">DC max &mdash; likström, snabbladdning</strong><br>' +
        'Högsta effekt bilen kan ta emot vid en publik snabbladdare. Taket sätts av batteriets ' +
        'kemi, temperatur och hälsa, och ligger i praktiken mellan ca 50 kW för äldre eller ' +
        'enklare modeller och 250&#x2013;350 kW för modern snabbladdningsteknik. Högre värde ger ' +
        'betydligt kortare stopp på långresa &#x2013; typiskt 10&#x2013;80&nbsp;% på 20&#x2013;30 minuter &#x2013; ' +
        'förutsatt att laddstolpen kan leverera lika mycket.' +
        '<div style="height:8px"></div>' +
        '<strong style="color:rgba(255,255,255,.92)">AC max &mdash; växelström, normalladdning</strong><br>' +
        'Högsta effekt bilen klarar från en laddbox eller normalladdstolpe. Den gränsen sitter i ' +
        'bilens interna ombordladdare, inte i elen: vanliga värden är 11 kW (trefas 16&nbsp;A) och ' +
        '22 kW (trefas 32&nbsp;A). Har bilen AC max 11 kW spelar det ingen roll om laddboxen klarar ' +
        '22 kW &#x2013; bilen laddar ändå i högst 11 kW.' +
        '<div style="height:8px"></div>' +
        '<strong style="color:rgba(255,255,255,.92)">Varför AC max sällan avgör valet</strong><br>' +
        'AC-laddning sker nästan alltid hemma eller på jobbet, och då står bilen parkerad i ' +
        'timmar ändå. 11 kW fyller ett normalstort batteri på 6&#x2013;8 timmar, alltså över en ' +
        'natt &#x2013; att bilen skulle klara 22 kW ändrar inget när den står stilla till morgonen. ' +
        'De flesta svenska hemmainstallationer ger dessutom 11 kW; 22 kW kräver särskild el dragen ' +
        'till huset.' +
        '<div style="height:6px"></div>' +
        'Viktigare att jämföra är <strong>DC-effekten</strong> (hur korta pauserna blir på ' +
        'långresa), <strong>räckvidden</strong> (hur ofta du behöver stanna alls) och ' +
        '<strong>förbrukningen per mil</strong> (vad bilen kostar att äga över tid).' +
        '<div style="height:8px"></div>' +
        '<span style="color:rgba(255,255,255,.55)">Båda talen är toppeffekt under ideala ' +
        'förhållanden. Verklig effekt sjunker med kallt batteri och stigande laddnivå &#x2013; ' +
        'sista biten till 100&nbsp;% är alltid långsam. Ruttplaneraren här räknar redan med ' +
        'bilens DC max mot vad varje stolpe klarar, och tar det lägsta av de två.</span>' +
      '</div>';
    box.parentNode.insertBefore(el, box.nextSibling);
  }

  function conLabel(t) { return { type2:"Type 2", ccs:"CCS", chademo:"CHAdeMO" }[t] || t; }

  document.getElementById("ev-daily-mil").addEventListener("input", renderSpecs);

  // Årlig körsträcka förvald till den genomsnittliga svenskens 1 243 mil.
  //
  // Fältet stod tomt, och laddfrekvensbadgen ("ladda var 4:e dag") är den enda uppgiften i
  // hela specraden som KRÄVER en körsträcka — chargingFreqBadge returnerar null utan den.
  // Alltså saknade badgen tills man råkade fylla i rutan, och en bil man valde såg ut att
  // sakna uppgiften helt. Ett förval gör att raden alltid renderas komplett, och siffran är
  // inte gissad: den är riksgenomsnittet, alltså rätt svar för den som inte vet sitt eget.
  //
  // Skriver användaren något eget rörs det aldrig — förvalet sätts bara i ett tomt fält, så
  // en ifylld siffra överlever att skriptet körs om.
  //
  // step=1 sätts här: markupen har step=100, och 1243 är inte en multipel av 100. Talet blir
  // då stepMismatch, vilket gör fältet :invalid och får pilarna att hoppa till 1200/1300.
  const SVENSK_SNITTMIL = 1243;
  (function forvaljKorstracka() {
    const f = document.getElementById("ev-daily-mil");
    if (!f) return;
    f.step = "1";
    if (!f.value) f.value = String(SVENSK_SNITTMIL);
    const hint = document.createElement("div");
    hint.className = "ev-mil-hint";
    hint.innerHTML = "Förvalt: <b>1 243 mil/år</b> — genomsnittssvensken. Ändra till din egen siffra.";
    f.parentNode.insertBefore(hint, f.nextSibling);
    f.addEventListener("input", function () { window.evLaddRita(); window.evMinRita(); });
  })();

  function chargingFreqBadge(rangeMil) {
    const annualMil = parseFloat(document.getElementById("ev-daily-mil").value);
    if (!annualMil || isNaN(annualMil) || !rangeMil) return null;
    const dailyMil = annualMil / 365;
    const usableMil = rangeMil * 0.85 * 0.60;
    const days = usableMil / dailyMil;
    let label;
    if (days < 1)        label = `${Math.ceil(7 / days)} ggr/vecka`;
    else if (days < 1.5) label = "ladda varje dag";
    else if (days < 2.5) label = "ladda varannan dag";
    else                 label = `ladda var ${Math.round(days)}:e dag`;
    return `🔋 ${label}`;
  }

  document.querySelectorAll("[data-sort]").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-sort]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.sort = btn.dataset.sort;
      sokStationer();
    });
  });

  document.querySelectorAll(".ev-filter-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".ev-filter-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.filter = btn.dataset.filter;
      renderStationer();
    });
  });

  const locPrick = document.getElementById("ev-loc-dot"), locText = document.getElementById("ev-loc-text");
  function setLoc(type, text) {
    locPrick.className = "ev-location-dot " + type;
    locText.textContent = text;
    evRuttpanel().querySelector('#ev-route-start-label').textContent = state.city || 'Din position (GPS)';
  }

  // Överst på sidan väljer man bara bil och körsträcka (2026-12-20). Positionen, sorteringen och
  // filtret gäller laddstationerna och flyttas till ruttplaneraren. Flyttas av skriptet, för
  // WP-sidan är en manuell kopia av markupen.
  (function flyttaStationsval() {
    const nara = evRuttpanel().querySelector('#ev-nara-val');
    [locPrick, document.querySelector('[data-sort]'), document.querySelector('.ev-filter-btn')].forEach(function (el) {
      const rad = el && el.closest('.ev-controls > div');
      if (rad) nara.appendChild(rad);
    });
    const not = document.querySelector('.ev-app .ev-disclaimer'), karta = document.getElementById('ev-map');
    if (not) evRuttpanel().appendChild(not);
    if (karta) evRuttpanel().querySelector('#ev-route-karta').appendChild(karta);
  })();

  /** Det som saknas för att laddstationerna ska gå att visa. Syns bara i ruttplaneraren. */
  function platsRad(text) {
    state.platsText = text;
    renderStationer();
  }

  // WP-sidan börjar med spinnern "Hämtar din position…", en .ev-status som renderTipsOnly väntar på.
  setOutput('');
  renderTipsOnly();
  platsRad('Hämtar din position för att hitta laddstationer …');

  if (!navigator.geolocation) {
    setLoc("error", "GPS stöds inte i denna webbläsare");
    platsRad('Laddstationerna kräver GPS, som den här webbläsaren saknar. Allt annat fungerar.');
  } else {
    navigator.geolocation.getCurrentPosition(
      async pos => {
        state.lat = pos.coords.latitude; state.lon = pos.coords.longitude;
        setLoc("", "Position hittad");
        reverseGeocode(state.lat, state.lon);
        evElprisRemsa();
        renderStationer();
        if (state.hubbAmne === 'Planera rutt') sokStationer();
      },
      () => {
        setLoc("error", "Kunde inte hämta GPS-position");
        platsRad('Vill du se laddstationer nära dig? Tillåt platsåtkomst i webbläsaren och ladda om sidan.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function reverseGeocode(lat, lon) {
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`,
        { headers: { "User-Agent": "EV-Laddning-App/1.0" } });
      const d = await r.json();
      const city = d.address?.city || d.address?.town || d.address?.village || d.address?.municipality || "";
      if (city) { state.city = city; setLoc("", city); }
    } catch (_) {}
  }

  /**
   * Laddstationerna och AI-rekommendationen. Hämtas först när man valt "Planera rutt", och en gång
   * per bil, plats och sortering: förut söktes allt så fort en bil valdes.
   */
  async function sokStationer() {
    if (state.lat === null || state.carIndex === null) return;
    const nyckel = [state.carIndex, state.sort, state.lat.toFixed(3), state.lon.toFixed(3)].join();
    if (state.sokNyckel === nyckel) return;
    state.sokNyckel = nyckel;
    state.operatorFilter = state.lastData = state.sokFel = null;
    state.soker = true;
    renderStationer();
    let data = null, fel = null;
    try {
      const cityParam = state.city ? `&city=${encodeURIComponent(state.city)}` : "";
      const resp = await fetch(`${API}/api/stations?lat=${state.lat}&lon=${state.lon}&carIndex=${state.carIndex}&sort=${state.sort}${cityParam}`);
      data = await resp.json().catch(function () { return null; });
      // 429 bär ett svenskt besked ("För många förfrågningar ..."): visa det hellre än statuskoden.
      if (!resp.ok) throw new Error(data && data.error || "HTTP " + resp.status);
    } catch (e) { data = null; fel = e.message; }
    if (state.sokNyckel !== nyckel) return;   // man hann byta bil eller sortering
    state.soker = false;
    state.lastData = data;
    if (fel) { state.sokFel = fel; state.sokNyckel = null; }
    renderStationer();
    window.evCalcUpdate();
  }

  const OPERATOR_URLS = {
    recharge:   "https://rechargeinfra.com/se/",
    ionity:     "https://www.ionity.eu/",
    incharge:   "https://incharge.vattenfall.se/",
    circlek:    "https://www.circlek.se/laddning",
    tesla:      "https://www.tesla.com/sv_SE/supercharger",
    bee:        "https://bee-charging.com",
    eon:        "https://www.eon.se/elbil",
    clever:     "https://www.clever.dk/priser",
    mer:        "https://se.mer.eco/",
    allego:     "https://www.allego.eu/sv/",
    eviny:      "https://www.eviny.se/",
    st1:        "https://www.st1.se/"
  };

  function operatorUrl(name) {
    if (!name) return null;
    const l = name.toLowerCase();
    if (l.includes("recharge"))                              return OPERATOR_URLS.recharge;
    if (l.includes("ionity"))                                return OPERATOR_URLS.ionity;
    if (l.includes("incharge") || l.includes("vattenfall")) return OPERATOR_URLS.incharge;
    if (l.includes("circle k") || l.includes("circlek"))    return OPERATOR_URLS.circlek;
    if (l.includes("tesla"))                                 return OPERATOR_URLS.tesla;
    if (l.includes("bee"))                                   return OPERATOR_URLS.bee;
    if (l.includes("e.on") || l.includes("eon"))             return OPERATOR_URLS.eon;
    if (l.includes("clever"))                                return OPERATOR_URLS.clever;
    if (l.includes("mer"))                                   return OPERATOR_URLS.mer;
    if (l.includes("allego"))                                return OPERATOR_URLS.allego;
    if (l.includes("eviny"))                                 return OPERATOR_URLS.eviny;
    if (l.includes("st1"))                                   return OPERATOR_URLS.st1;
    return null;
  }

  /**
   * Sidan: ämneskartan, tabellerna, nyheterna och videorna. Behöver varken plats eller sökning
   * (2026-12-20). Laddstationerna ritas för sig i ruttplaneraren, se renderStationer.
   */
  function renderSida() {
    let factHtml = "";
    if (state.carIndex !== null && state.cars.length > 0) {
      const selectedName = state.cars[state.carIndex]?.name;
      // PRISET I TABELLERNA ÄR BEGAGNATPRISET PÅ BLOCKET (2026-12-13): genomsnittet av
      // annonserna, högst 15 000 mil. Förut stod ev_spec.price_kr här, ett europeiskt listpris
      // omräknat från euro och aldrig uppdaterat — MG ZS EV 300 tkr och Renault Zoe 270 tkr,
      // medan en begagnad kostar runt 155 tkr. En bil utan minst tre annonser får inget pris
      // ("–") hellre än ett påhittat, och räknas inte med i km per 100 000 kr.
      const begKr = name => {
        const p = state.begPris && state.begPris.bilar && state.begPris.bilar[name];
        return p && p.snittKr > 0 ? p.snittKr : null;
      };
      // "modell": versionen hade för få egna annonser, och snittet gäller hela modellen (≈).
      const begModell = name => {
        const p = state.begPris && state.begPris.bilar && state.begPris.bilar[name];
        return !!(p && p.niva === 'modell');
      };
      const medRackvidd = state.cars.filter(c => c.rangeKm > 0);
      const medBegPris  = medRackvidd.filter(c => begKr(c.name));
      const prisKalla = state.begPris
        ? 'Pris = genomsnittet för begagnade av just den versionen på Blocket (högst 15 000 mil), uppdateras varje vecka. ≈ = för få annonser för versionen, snittet gäller hela modellen. – = färre än tre annonser.'
        : 'Begagnatpriserna från Blocket hämtas…';
      const tkrText = kr => Math.round(kr / 1000).toLocaleString('sv-SE') + ' tkr';
      const kostar = kr => kr ? ` – begagnad kostar den ~${tkrText(kr)} i snitt på Blocket.` : ' – inga begagnade till salu på Blocket just nu.';

      // Värdemeningen räknas här och inte i backenden, så att den bygger på samma priser som
      // tabellen under den. Chatten får samma mening (state.vardeFakta).
      const vardeLista = medBegPris
        .map(c => ({ name: c.name, val: Math.round(c.rangeKm * 100000 / begKr(c.name)), km: c.rangeKm, price: begKr(c.name), prisModell: begModell(c.name) }))
        .sort((a, b) => b.val - a.val);
      const minPlats = vardeLista.findIndex(c => c.name === selectedName);
      const vardeFakta = vardeLista.length
        ? (minPlats >= 0
            ? `${selectedName} ger ${vardeLista[minPlats].val} km per 100 000 kr begagnad (~${tkrText(vardeLista[minPlats].price)} i snitt) – placering ${minPlats + 1} av ${vardeLista.length} bilar. Bäst värde: ${vardeLista[0].name} (${vardeLista[0].val} km/100 tkr).`
            : `Bäst värde begagnad: ${vardeLista[0].name} med ${vardeLista[0].val} km per 100 000 kr (~${tkrText(vardeLista[0].price)} i snitt).`)
        : null;
      state.vardeFakta = vardeFakta;

      // Uppmätt förbrukning ur Autocars "vardagstest", refererat av Vi Bilägare 2026-08-17:
      // https://www.vibilagare.se/nyheter/volvo-ex30-sticker-ut-en-av-de-torstigaste-elbilarna
      // Metoden är fyra varv på en bana i 30–80 km/tim med två stopp per varv, så att bilen
      // hinner återvinna energi vid inbromsning.
      //
      // EGEN TABELL och inte en kolumn i tabellerna nedan, av en konkret anledning: de
      // räknar på WLTP ur ev_spec, alltså typgodkännande, medan detta är UPPMÄTTA värden ur
      // ett enda test med en enda metod. Blandade i samma tabell hade de sett jämförbara ut
      // utan att vara det. Samma skäl till att Vi Bilägares egen EX30-långtestsiffra
      // (22,1 kWh/100 km över ett helt testår inklusive vintertest) står i brödtexten och
      // inte som en rad — ett annat test, alltså en annan skala.
      //
      // Renault 4 och MG4 Urban beskrivs i artikeln som "nästan lika snåla" men får ingen
      // egen siffra där. De står därför bara i brödtexten. Hitta aldrig på ett mätvärde för
      // att fylla en rad — samma regel som gäller priser i CarAdvice.
      const autocarForbrukning = [
        { name: 'Ford Puma Gen-E',                 val: 10.0 },
        { name: 'Honda Super-N',                   val: 11.0, approx: true },
        { name: 'BYD Dolphin Surf',                val: 11.0, approx: true },
        { name: 'Volvo ES90 (bakhjulsdrift)',      val: 12.4 },
        { name: 'Mini Aceman',                     val: 14.5 },
        { name: 'Citroën ë-C3',                    val: 15.5 },
        { name: 'Volvo EX30 ER Single Motor',      val: 17.3 }
      ];
      const kwh = v => v.toFixed(1).replace('.', ',');

      const modes = [
        // FYNDTABELLEN ligger först med flit — det är den enda tabellen som pekar på en
        // affär i stället för på en egenskap, och den bygger på två källor: nypriset från
        // Kvdbil och medianpriset från vår egen veckovisa Blocket-mätning. Tom lista före
        // första synken, och då faller moden bort av sig själv i filter(Boolean) nedan.
        ...(state.valueRetention.length ? [{
          icon: '📉', kind: 'varde', bild: 'fall', label: 'Störst värdetapp — fynd på begagnatmarknaden',
          colHeader: 'Kvar av nypris',
          data: state.valueRetention.map(v => ({
            name: v.model, val: v.retentionPct, price: v.medianPriceKr,
            ny: v.newPriceKr, antal: v.adCount, billigast: v.cheapestPriceKr
          })),
          formatVal: v => `${v} %`,
          factFn: (b) => `<strong>${b.name}</strong> har tappat mest: <strong>${100 - b.val} %</strong> av nypriset är borta på fem år. Ny kostade den <strong>${b.ny.toLocaleString('sv-SE')} kr</strong>, idag ligger medianen på <strong>${b.price.toLocaleString('sv-SE')} kr</strong>${b.billigast ? ` och billigaste exemplaret på ${b.billigast.toLocaleString('sv-SE')} kr` : ''}. <em>Årsmodell 2021, ${b.antal} annonser under 15 000 mil. ${state.valueRetentionKalla}; medianpriset är vår egen mätning på Blocket.</em>`
        }] : []),
        {
          icon: '🥤', kind: 'cons', bild: 'blixtar', label: 'Lägst uppmätt förbrukning', colHeader: 'kWh/100 km',
          // lägst är bäst här, tvärtemot de andra tabellerna som sorterar fallande
          data: [...autocarForbrukning].sort((a, b) => a.val - b.val),
          formatVal: v => `${kwh(v)} kWh`,
          factFn: (best) => `Småbil är inte samma sak som snål elbil: <strong>${best.name}</strong> drar minst av alla med <strong>${kwh(best.val)} kWh/100 km</strong> trots att den är en ombyggd bensinbil, medan <strong>Volvo EX30 ER Single Motor</strong> drar <strong>17,3</strong> – 70 % mer än den ungefär lika stora Puma och 40 % mer än den större ES90. <em>Autocars vardagstest via Vi Bilägare (2026-08-17); förbrukningen är avläst ur bilarnas egna mätare och alla kördes inte i samma väder. Renault 4 och MG4 Urban ligger nära toppen men fick ingen egen siffra.</em>`
        },
        {
          icon: '📊', bild: 'punkter', label: 'Räckvidd per 100 000 kr', colHeader: 'km/100 tkr',
          data: vardeLista, kalla: prisKalla,
          formatVal: v => `${v} km`,
          factFn: () => vardeFakta
        },
        {
          icon: '⚡', bild: 'matare', label: 'Snabbast DC-laddning', colHeader: 'DC max',
          data: state.cars.filter(c => c.maxDcKw > 0).map(c => ({ name: c.name, val: c.maxDcKw, price: begKr(c.name), prisModell: begModell(c.name) })).sort((a, b) => b.val - a.val),
          kalla: prisKalla,
          formatVal: v => `${v} kW`,
          factFn: (best) => `Snabbaste DC-laddning: ${best.name} med ${best.val} kW${kostar(best.price)}`
        },
        {
          icon: '🛣️', bild: 'vag', label: 'Längst räckvidd (WLTP)', colHeader: 'Räckvidd',
          data: medRackvidd.map(c => ({ name: c.name, val: c.rangeKm, price: begKr(c.name), prisModell: begModell(c.name) })).sort((a, b) => b.val - a.val),
          kalla: prisKalla,
          formatVal: v => `${v} km`,
          factFn: (best) => `Längst räckvidd: ${best.name} med ${best.val} km WLTP${kostar(best.price)}`
        },
        {
          icon: '🎯', kind: 'wltp', bild: 'glapp', label: 'WLTP vs verklig räckvidd', colHeader: 'Tappar',
          data: medRackvidd.map(c => {
            const real = Math.round(c.rangeKm * 0.85);
            return { name: c.name, val: c.rangeKm - real, price: begKr(c.name), wltp: c.rangeKm, real };
          }).sort((a, b) => b.val - a.val),
          formatVal: v => `-${v} km`,
          factFn: (best) => `Störst skillnad: ${best.name} – WLTP ${best.wltp} km men ~${best.real} km verklig räckvidd (tappar ~${best.val} km). Alla bilar beräknas med 85% av WLTP som tumregel.`
        }
      ];

      const tkrCell = c => !c.price ? '–' : c.prisModell
        ? '<span title="För få annonser för just den här versionen — snittet gäller hela modellen">≈' + Math.round(c.price / 1000) + ' tkr</span>'
        : Math.round(c.price / 1000) + ' tkr';

      // En rad i topplistan. Punkten under namnet är talet från noll, i förhållande till listans
      // största. För WLTP är punkten den verkliga räckvidden och strecket går till den officiella.
      const buildRow = (c, rank, hl, kind, formatVal, storst) => {
        const del = v => (v / storst).toFixed(3);
        // approx-raderna står som "omkring 11" i artikeln — tilde i stället för att låtsas
        // att 11,0 är avläst med en decimal.
        const tilde = c.approx ? '~' : '';
        const tal = kind === 'wltp' ? [c.wltp + ' km', '~' + c.real + ' km']
                  : kind === 'cons' ? [tilde + formatVal(c.val), tilde + (c.val / 10).toFixed(2).replace('.', ',')]
                  : [formatVal(c.val), tkrCell(c)];
        const ror = kind === 'wltp' ? '--v:' + del(c.real) + ';--hel:' + del(c.wltp) : '--v:' + del(c.val);
        return `<div class="ev-rl-rad${hl ? ' ev-rl-vald' : ''}" role="row" data-rad="${rank}"${hl ? ' data-vald="1"' : ''}>
              <span class="ev-rl-nr" role="cell">${rank}</span>
              <span class="ev-rl-namn" role="cell">${esc(c.name)}${hl ? ' <span class="ev-picker-din">Vald</span>' : ''}<i class="ev-rl-ror" style="${ror}" aria-hidden="true"></i></span>
              <span class="ev-rl-v1" role="cell">${tal[0]}</span>
              <span class="ev-rl-v2" role="cell">${tal[1]}</span>
            </div>`;
      };

      // Bilden överst: de tre första och din bil, numrerade som i listan. Under den står samma
      // bilar som knappar med namn och tal. Ett klick i bilden eller på knappen rullar listan dit.
      const buildBild = (bild, data, formatVal) => {
        const min = data.findIndex(c => c.name === selectedName);
        const platser = [0, 1, 2].filter(i => i < data.length);
        // Förbrukningen har så få bilar att den törstigaste får vara med som jämförelse.
        [min, bild === 'blixtar' ? data.length - 1 : -1].forEach(i => { if (i > 2 && !platser.includes(i)) platser.push(i); });
        platser.sort((a, b) => a - b);
        const b = evJamforBild(bild, data, platser, min);
        return `<div class="ev-jb"><svg viewBox="0 0 360 ${b.h}" role="img" aria-label="${esc(b.text)}">${b.svg}</svg>
            <div class="ev-jb-not">${b.text}</div><div class="ev-jb-bilar">` + platser.map(i => {
          const c = data[i], tal = (c.approx ? '~' : '') + formatVal(c.val);
          return `<button type="button" class="ev-jb-bil${i === min ? ' ev-jb-din' : ''}" data-till="${i + 1}" aria-label="Plats ${i + 1}: ${esc(c.name)}, ${tal}. Visa i listan">
              <span class="ev-jb-nr">${i + 1}</span><span class="ev-jb-namn">${esc(c.name)}${i === min ? ' <span class="ev-picker-din">Vald</span>' : ''}</span><b>${tal}</b></button>`;
        }).join('') + '</div></div>';
      };

      const slides = modes.map((mode, mi) => {
        const { icon, label, colHeader, data, formatVal, factFn } = mode;
        if (!data.length) return '';
        const factText = factFn(data[0]);
        const kallRad = mode.kalla ? `<div style="margin-top:6px;font-size:11.5px;color:#8ea3c7;">${mode.kalla}</div>` : '';
        // kind sätts explicit på moden. Förut lästes den ur ikonen (icon === '🎯'), vilket
        // band radlayouten till en emoji — en ikonändring hade tyst gett fel kolumner.
        const kind = mode.kind || 'default';
        const th1 = kind === 'wltp' ? 'WLTP' : colHeader;
        const th2 = kind === 'wltp' ? '~Verklig' : kind === 'cons' ? 'kWh/mil' : kind === 'varde' ? 'Median idag' : 'Begagnat';
        const storst = kind === 'varde' ? 100 : Math.max(...data.map(c => kind === 'wltp' ? c.wltp : c.val));
        const rows = data.map((c, i) => buildRow(c, i + 1, c.name === selectedName, kind, formatVal, storst)).join('');
        // Finns den valda bilen inte i just den här listan säger rutan det, i stället för att
        // låta läsaren leta efter en rad som inte finns.
        const saknas = selectedName && !data.some(c => c.name === selectedName)
          ? `<div style="margin-top:6px;font-size:12px;color:#9fb6e0;">Bilen du valt, <strong>${esc(selectedName)}</strong>, finns inte i den här listan.</div>`
          : '';
        return `<div class="ev-fact-slide" data-slide="${mi}" style="display:${mi===0?'flex':'none'};gap:12px;align-items:flex-start;">
          <div class="ev-funfact-icon">${icon}</div>
          <div style="flex:1;min-width:0">
            <div class="ev-funfact-label">${label}</div>
            <div class="ev-funfact-text" style="margin-bottom:10px;">${factText}</div>
            ${buildBild(mode.bild, data, formatVal)}
            <div class="ev-rl" role="table" aria-label="${label}">
              <div class="ev-rl-rad ev-rl-topp" role="row">
                <span role="columnheader">#</span><span role="columnheader">Bil</span>
                <span class="ev-rl-v1" role="columnheader">${th1}</span><span class="ev-rl-v2" role="columnheader">${th2}</span>
              </div>
              <!-- FAST höjd, inte max-height: listorna har olika många rader (förbruknings-
                   listan ett tiotal, de andra över 300), och med max-height hoppade kortet i
                   storlek vid varje slidebyte. -->
              <div class="ev-fact-scroll" role="rowgroup" tabindex="0" aria-label="${label}, hela listan">${rows}</div>
            </div>
            ${saknas}${kallRad}
          </div>
        </div>`;
      }).filter(Boolean).join('');

      const dots = modes.map((_, i) =>
        `<button class="ev-fact-dot${i===0?' ev-fact-dot-active':''}" data-dot="${i}" aria-label="Fakta ${i+1}"></button>`
      ).join('');

      // Avdelaren låg förut här, före tabellkarusellen. Den är flyttad till en gemensam
      // rubrik över BÅDA karusellerna (se evCarouselSection) — de hör ihop och ska läsas
      // som ett område, inte som två lösryckta kort med var sitt avbrott emellan.
      factHtml += `
        <div class="ev-funfact-card" id="ev-fact-carousel" style="flex-direction:column;align-items:stretch;gap:0;">
          <div id="ev-fact-slides" data-slides style="position:relative;">${slides}</div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;">
            <button class="ev-fact-nav" data-carousel-prev>‹</button>
            <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:6px;">${dots}</div>
            <button class="ev-fact-nav" data-carousel-next>›</button>
          </div>
          <div class="ev-fact-progress"><div class="ev-fact-progress-bar"></div></div>
          <div style="display:flex;justify-content:center;margin-top:10px;">
            <button class="ev-fact-play" data-carousel-play aria-pressed="false" title="Pausa karusellen">
              <span class="ev-fact-play-icon">⏸</span><span data-carousel-play-label>Paus</span>
            </button>
          </div>
        </div>`;
    }

    setOutput(carouselArea(buildFunfactHtml(null), factHtml, buildNyhetsHtml(), buildVideoHtml(), buildBastaHtml()));
  }

  function evBindStationer(ut) {
    // Stationslistans öppna/stäng. Etiketten för stängt läge bärs i data-open-label, så
    // antalet stationer inte behöver räknas om här — det är renderingen som vet det.
    const stToggle = document.getElementById('ev-stations-toggle');
    if (stToggle) {
      stToggle.addEventListener('click', () => {
        const oppen = stToggle.getAttribute('aria-expanded') !== 'true';
        state.stationsOpen = oppen;
        stToggle.setAttribute('aria-expanded', String(oppen));
        const body = document.getElementById('ev-stations-body');
        if (body) body.style.display = oppen ? 'block' : 'none';
        const label = document.getElementById('ev-stations-toggle-label');
        if (label) label.textContent = oppen ? 'Dölj stationerna' : stToggle.dataset.openLabel;
      });
    }

    ut.querySelectorAll(".ev-op-chip").forEach(btn => {
      btn.addEventListener("click", () => {
        state.operatorFilter = btn.dataset.op || null;
        renderStationer();
      });
    });

    ut.querySelectorAll(".ev-fav-btn").forEach(btn => {
      btn.addEventListener("click", async () => {
        const lat = parseFloat(btn.dataset.lat);
        const lon = parseFloat(btn.dataset.lon);
        const station = state.lastData?.stations.find(s => Math.abs(s.lat - lat) < 0.0005);
        if (station) await toggleFavorite(station);
      });
    });

    ut.querySelectorAll(".ev-fav-remove").forEach(btn => {
      btn.addEventListener("click", async () => {
        const id = parseInt(btn.dataset.id);
        const fav = state.favorites.find(f => f.id === id);
        if (fav) await toggleFavorite({ lat: fav.lat, lon: fav.lon, name: fav.name, address: fav.address, maxEffKw: fav.maxEffKw, connectorType: fav.connectorType, operator: fav.operator });
      });
    });
  }

  /**
   * Tre laddförslag överst i stationslistan (2026-12-21), i stället för "Närmaste snabbladdare".
   * Hemmaladdningstipset står kvar under dem. Förslagen:
   *  - 💰 Mest prisvärd: lägst kostnad för 20→80 % MED parkeringen. En AC-laddare i ett p-hus kan
   *    bli dyrare än en vid köpcentrum där parkeringen är gratis, fast kWh-priset är lägre.
   *  - ⚡ Snabbladdning: billigaste DC-laddaren (50 kW och uppåt), när det måste gå fortare. Nätverkets
   *    medlemspris räknas (Recharge Move), och då säger kortet att det kräver medlemskap.
   *  - 🚀 Ultrasnabb: billigaste laddaren på 200 kW och uppåt (Circle K, IONITY ...), bara för bilar
   *    som tar minst 150 kW.
   * Är priserna nästan lika (högst 10 % över det lägsta) vinner platsen med flest laddare, för där är
   * chansen störst att någon är ledig (2026-12-22).
   * Samma station visas bara en gång. Underlaget är backendens kandidater: alla laddare i
   * sökområdet som har ett pris, inte bara de fem i listan. Laddare utan pris och "gratis för
   * kunder" räknas inte, eftersom vi inte vet vad de kostar.
   */
  function laddForslag(data, car) {
    const kand = (data.kandidater && data.kandidater.length) ? data.kandidater : (data.stations || []);
    const kwh = car && car.batteryKwh ? car.batteryKwh * 0.6 : 40;
    const rader = kand.map(s => {
      const pris = tolkaLaddpris(s.chargepricePerKwh || s.usageCost);
      if (pris.gratis || !(pris.krPerKwh > 0)) return null;
      const u = parkeringUnderLaddning(s, car);
      const dc = String(s.connectorType || "").includes("DC");
      const ab = abonnemangFor(s), abKr = ab ? tolkaLaddpris(ab.pris).krPerKwh : null;
      return { s, kr: pris.krPerKwh, lagst: abKr > 0 ? Math.min(pris.krPerKwh, abKr) : pris.krPerKwh,
        antal: s.connectorCount || 0, park: u ? u.kr : 0, total: Math.round(kwh * pris.krPerKwh + (u ? u.kr : 0)), dc, kw: Math.max(s.stationKw || 0, s.maxEffKw || 0) };
    }).filter(Boolean);
    const tagna = new Set(), ut = [];
    const valj = (lista, nyckel, mall) => {
      const kvar = lista.filter(x => !tagna.has(x.s.name));
      if (!kvar.length) return;
      const tak = Math.min.apply(null, kvar.map(x => x[nyckel])) * 1.1;
      const r = kvar.filter(x => x[nyckel] <= tak)
        .sort((a, b) => (a.antal === b.antal ? 0 : b.antal - a.antal) || a[nyckel] - b[nyckel] || a.s.distanceKm - b.s.distanceKm)[0];
      tagna.add(r.s.name);
      ut.push(Object.assign({ s: r.s, rad: r, kwh, car }, mall));
    };
    valj(rader, "total", { ikon: "💰", rubrik: "Mest prisvärd · laddning + parkering" });
    valj(rader.filter(r => r.dc && r.kw >= 50), "lagst", { ikon: "⚡", rubrik: "Snabbladdning · när det måste gå fort" });
    // En bil som tar under 150 kW laddar inte fortare på 200 kW än på snabbladdaren ovan.
    if (!car || !car.maxDcKw || car.maxDcKw >= 150) valj(rader.filter(r => r.dc && r.kw >= 200), "kr", { ikon: "🚀", rubrik: "Ultrasnabb · 200 kW och uppåt" });
    return ut;
  }

  /**
   * Den vanliga publika laddaren (AC) som laddsidan visar: samma urval som förslaget "Mest prisvärd"
   * (pris med parkering, flest laddare när det är nästan lika), men utan snabbladdarna. Null när inget hittats.
   */
  function evPublikLaddare(bil) {
    const d = state.lastData || {}, p = state.publikaLaddare;
    const alla = d.kandidater && d.kandidater.length ? d.kandidater : (p && p.laddare) || [];
    const f = laddForslag({ kandidater: alla.filter(s => !String(s.connectorType || "").includes("DC") && s.stationKw >= 11) }, bil)[0];
    return f ? { namn: f.s.name, km: f.s.distanceKm, kw: Math.round(f.rad.kw), kr: f.rad.kr, antal: f.rad.antal, park: parkeringFor(f.s) } : null;
  }

  function evUtomlands(s) { return !!s.country && s.country !== 'SE'; }

  /** Nätverkets abonnemang ur nattrutinens lista, om stationen hör till ett nätverk som har ett. */
  function abonnemangFor(s) {
    if (evUtomlands(s)) return null;   // medlemspriserna är svenska
    const text = ((s.operator || "") + " " + (s.name || "")).toLowerCase();
    const p = (state.natverkspriser || []).find(x => x && x.abonnemang && x.natverk && text.includes(String(x.natverk).toLowerCase()));
    return p ? p.abonnemang : null;
  }

  function forslagKort(f) {
    const s = f.s, url = operatorUrl(s.operator) || operatorUrl(s.name);
    const nm = s.name.length > 42 ? s.name.slice(0, 40) + "…" : s.name;
    const kw = Math.round(Math.max(s.stationKw || 0, s.maxEffKw || 0));
    const pris = s.chargepricePerKwh || s.usageCost || "";
    const delar = [s.distanceKm.toFixed(1) + " km bort", s.connectorType];
    if (pris) delar.push(esc(pris));
    if (f.rad && f.rad.antal > 1) delar.push(f.rad.antal + " laddare");
    const tar = f.car ? (f.rad.dc ? f.car.maxDcKw : f.car.maxAcKw) : 0;
    if (tar > 0 && tar < kw) delar.push("bilen laddar upp till " + String(tar).replace(".", ",") + " kW");
    let kostnad = "";
    if (f.rad) {
      const park = parkeringFor(s);
      kostnad = "20→80 % ~" + f.rad.total + " kr"
        + (f.rad.park ? " varav parkering ~" + f.rad.park + " kr" : park && !park.avgift ? " · 🅿️ " + esc(park.text) : "");
      const ab = abonnemangFor(s), abKr = ab ? tolkaLaddpris(ab.pris).krPerKwh : null;
      if (ab && abKr && abKr < f.rad.kr)
        kostnad += " · med " + esc(ab.namn) + " " + String(abKr.toFixed(2)).replace(".", ",") + " kr/kWh (kräver medlemskap, " + ab.manad + " kr/mån): ~" + Math.round(f.kwh * abKr) + " kr";
    }
    return `
        <div class="ev-fast-highlight">
          <div class="ev-fast-highlight-icon">${f.ikon}</div>
          <div class="ev-fast-highlight-body">
            <div class="ev-fast-highlight-label">${f.rubrik}</div>
            <div class="ev-fast-highlight-title">${esc(nm)} · ${kw} kW</div>
            <div class="ev-fast-highlight-sub">${delar.join(" · ")}</div>
            ${kostnad ? `<div class="ev-fast-highlight-sub" style="margin-top:2px;opacity:.9">${kostnad}</div>` : ""}
          </div>
          ${url ? `<a class="ev-fast-highlight-link" href="${url}" target="_blank" rel="noopener">Se priser →</a>` : ""}
        </div>`;
  }

  /**
   * Rekommendationen i ord (2026-12-22), byggd på samma förslag som korten: först den mest prisvärda
   * laddaren med parkeringen inräknad, i andra hand snabbladdaren. AI:n skrev den förut ur de närmaste
   * stationerna, och då kunde den säga emot korten och föreslå laddare med parkeringsavgift.
   * Texten vänder sig till den som funderar på bilen och inte äger den än. Ren text; null utan förslag.
   */
  function evRekommendation(data, car) {
    const f = car ? laddForslag(data, car) : [];
    if (!f.length) return null;
    const kr = n => n.toFixed(2).replace(".", ",") + " kr/kWh";
    const tid = x => {
      const min = x.rad.dc ? (dcLaddtidMin(car.batteryKwh, 20, 80, car.maxDcKw, x.rad.kw) || {}).min
        : car.batteryKwh > 0 ? Math.round(car.batteryKwh * 0.6 / Math.min(x.rad.kw, car.maxAcKw || 11) * 60) : null;
      return min ? evTid(min) : null;
    };
    const plats = x => x.s.name + " (" + x.s.distanceKm.toFixed(1).replace(".", ",") + " km bort)";
    const a = f[0], b = f.find(x => x !== a && x.rad.dc), park = parkeringFor(a.s), t = tid(a);
    const kand = data.kandidater && data.kandidater.length ? data.kandidater : (data.stations || []);
    const undviker = park && !park.avgift && kand.some(s => s.distanceKm < a.s.distanceKm && (parkeringFor(s) || {}).avgift);
    let ut = "Med en " + car.name + " skulle du helst ladda på " + plats(a) + ": " + kr(a.rad.kr)
      + (a.rad.antal > 1 ? " och " + a.rad.antal + " laddare" : "") + ". "
      + (park ? park.text + (undviker ? ", så du slipper parkeringsavgiften som laddare närmare dig har. " : ". ") : "")
      + "Från 20 till 80 % kostar det ungefär " + a.rad.total + " kr" + (t ? " och tar " + t : "") + ".";
    if (b) {
      const ab = abonnemangFor(b.s), abKr = ab ? tolkaLaddpris(ab.pris).krPerKwh : null, tb = tid(b);
      ut += " I andra hand, när det måste gå fort: " + (ab ? ab.namn + " vid " : "") + plats(b) + (tb ? ", " + tb : "") + " för " + kr(b.rad.kr)
        + (abKr > 0 && abKr < b.rad.kr ? ", eller " + kr(abKr) + " med medlemskap för " + ab.manad + " kr/mån" : "") + ".";
    }
    return ut;
  }

  /** Laddstationerna nära dig, rekommendationen och favoriterna, under "Planera rutt". */
  function renderStationer() {
    const ut = evRuttpanel().querySelector('#ev-nara-ut'), data = state.lastData;
    if (!data) {
      ut.innerHTML = state.soker ? '<div class="ev-status"><div class="ev-spinner"></div>Söker laddstationer och frågar AI…</div>'
        : '<div class="ev-status">' + (state.sokFel ? 'Fel: ' + esc(state.sokFel)
          : state.lat === null ? esc(state.platsText || 'Hämtar din position…') : 'Välj en elbil överst på sidan, så visas laddstationerna som passar den.') + '</div>';
      evVisaKarta();
      return;
    }
    const { carName, stations, recommendation } = data;

    const uniqueOps = [...new Set(
      stations
        .filter(s => s.operator && !s.operator.includes("Unknown") && s.operator.trim() !== "")
        .map(s => s.operator)
    )].sort();

    let visible = state.filter === "fast"
        ? stations.filter(s => s.connectorType.includes("DC") && s.maxEffKw >= 50)
        : stations;
    if (state.operatorFilter) visible = visible.filter(s => s.operator === state.operatorFilter);
    const top = visible.slice(0, 10);
    let html = "";
    let stationsHtml = "";

    const car0 = state.carIndex !== null ? state.cars[state.carIndex] : null;
    const forslag = laddForslag(data, car0);
    if (forslag.length) {
      stationsHtml += '<div class="ev-forslag" style="display:grid;gap:8px;margin-bottom:12px;">' + forslag.map(forslagKort).join("") + '</div>';
    } else {
      const fastDC = stations
        .filter(s => s.maxEffKw >= 50 && s.connectorType.includes("DC"))
        .sort((a, b) => a.distanceKm - b.distanceKm)[0] || data.nearestDc;
      if (fastDC) stationsHtml += forslagKort({ ikon: "⚡", rubrik: "Närmaste snabbladdare", s: fastDC });
    }

    if (state.sort === "price") {
      const bat = state.carIndex !== null ? state.cars[state.carIndex]?.batteryKwh : null;
      const homeMin = bat ? Math.round(bat * 1.5) : null;
      const homeMax = bat ? Math.round(bat * 3.5) : null;
      const homeCostStr = homeMin ? ` · 🔋 Full laddning ~${homeMin}–${homeMax} kr` : "";
      html += `
        <div class="ev-home-tip">
          <div class="ev-home-tip-icon">🏠</div>
          <div><strong>Billigast: hemmaladdning</strong>
          <span> · ~1,50–3,50 kr/kWh beroende på elavtal${homeCostStr}. Ladda hemma om du kan!</span></div>
        </div>`;
    }

    const rek = evRekommendation(data, car0);
    if (rek || recommendation) {
      html += `
        <div class="ev-ai-card">
          <div class="ev-ai-icon">${rek ? "📍" : "🤖"}</div>
          <div style="flex:1">
            <div class="ev-ai-label" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              ${rek ? "Rekommendation" : "AI-rekommendation"} · ${carName}
              ${rek ? "" : '<span style="font-size:10px;font-weight:700;letter-spacing:0.6px;background:#f55036;color:#fff;border-radius:4px;padding:2px 7px;white-space:nowrap;">⚡ GROQ</span>'}
            </div>
            <div class="ev-ai-text">${rek ? esc(rek) : recommendation}</div>
          </div>
        </div>`;
    }

    if (state.favorites.length > 0) {
      html += `<div class="ev-favorites-section">
        <div class="ev-favorites-title">♥ Mina favoriter (${state.favorites.length})</div>
        ${state.favorites.map(f => `
          <div class="ev-fav-item">
            <span class="ev-fav-item-name">${f.name}</span>
            <span class="ev-fav-item-meta">⚡ ${Math.round(f.maxEffKw)} kW · ${f.connectorType}</span>
            <button class="ev-fav-remove" data-id="${f.id}" title="Ta bort">✕</button>
          </div>`).join("")}
      </div>`;
    }

    if (uniqueOps.length > 1) {
      const chipAll = !state.operatorFilter ? ' ev-op-active' : '';
      stationsHtml += `<div class="ev-op-chips" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
        <button class="ev-op-chip${chipAll}" data-op="">Alla</button>
        ${uniqueOps.map(op => {
          const act = state.operatorFilter === op ? ' ev-op-active' : '';
          return `<button class="ev-op-chip${act}" data-op="${op}">${op}</button>`;
        }).join('')}
      </div>`;
    }

    const filterNote = state.filter === "fast" ? " · DC ≥50 kW" : "";
    const opNote = state.operatorFilter ? ` · ${state.operatorFilter}` : "";
    stationsHtml += `
      <div class="ev-results-header">
        <strong>${stations.length} kompatibla stationer inom 15 km</strong>
        <span>Topp ${top.length}${filterNote}${opNote}</span>
      </div>`;

    top.forEach((s, i) => {
      const speedClass = s.maxEffKw >= 100 ? "fast" : s.maxEffKw >= 22 ? "medium" : "slow";
      const kwClass    = speedClass === "fast" ? "kw-fast" : speedClass === "medium" ? "kw-medium" : "kw-slow";
      const rawPrice   = s.chargepricePerKwh || s.usageCost || "";
      const car        = state.carIndex !== null ? state.cars[state.carIndex] : null;
      const battery    = car?.batteryKwh ?? null;
      const realMil    = verkligaMil(car?.rangeKm);
      const pris       = tolkaLaddpris(rawPrice);
      const isFree     = pris.gratis;
      const fullCost   = fullLaddningKr(battery, pris.krPerKwh, pris.gratis);
      const krPerMil   = krPerMilAv(fullCost, realMil);
      const extraKr    = merKostnadMotHemma(battery, fullCost);
      const costHint   = fullCost
        ? `<div class="ev-cost-hint">🔋 Full laddning ~${fullCost} kr${krPerMil ? " · ~" + krPerMil + " kr/mil" : ""}</div>`
        : "";
      const homeHint   = extraKr
        ? `<div class="ev-home-compare">🏠 +${extraKr} kr jämfört med hemmaladdning</div>`
        : "";
      const displayPrice = (pris.varEur && pris.krPerKwh) ? `${pris.krPerKwh.toFixed(2)} kr/kWh` : rawPrice;
      const priceBadgeCls = isFree ? " free" : "";
      const okantPris  = !rawPrice && evUtomlands(s) ? `<div class="ev-cost-hint">Priset står i operatörens app</div>` : "";
      const priceBadge = rawPrice ? `<div class="ev-price-badge${priceBadgeCls}">${displayPrice}</div>${costHint}${homeHint}` : okantPris;
      const addr       = s.address ? `<div class="ev-station-addr">${s.address}</div>` : "";
      const opTag      = s.operator && !s.operator.includes("Unknown")
        ? `<span class="ev-operator-tag">${s.operator}</span>` : "";
      const connTag    = s.connectorCount > 0
        ? `<span class="ev-conncount-tag">🔌 ${s.connectorCount} laddpunkter</span>` : "";
      const isFav      = state.favorites.some(f => Math.abs(f.lat - s.lat) < 0.0005);
      const favClass   = isFav ? " saved" : "";
      const favTitle   = isFav ? "Ta bort favorit" : "Spara som favorit";
      const isDC       = s.connectorType.includes("DC");
      // Samma laddkurva som kalkylatorn, och bilens egen toppeffekt som tak: förut räknades
      // stationens 300 kW även för en bil som tar 92.
      const kortTid    = (battery && isDC && s.maxEffKw > 0) ? dcLaddtidMin(battery, 20, 80, car?.maxDcKw || s.maxEffKw, s.maxEffKw) : null;
      const timeMin    = kortTid ? kortTid.min : null;
      const timeStr    = timeMin === null ? null
          : timeMin < 60 ? `~${timeMin} min`
          : `~${Math.floor(timeMin/60)} tim ${timeMin % 60} min`;
      const timeTag    = timeStr ? `<span class="ev-time-tag">⏱ ${timeStr} (20→80%)</span>` : "";
      const parkTag    = parkeringTag(s, car);

      const _appEl = document.querySelector('.ev-app') || document.getElementById('ev-output');
      const isMob = (_appEl ? _appEl.offsetWidth : window.innerWidth) <= 600;
      if (isMob) {
        const priceBadgeMob = rawPrice ? `<span class="ev-price-badge${priceBadgeCls}" style="font-size:.7rem;padding:2px 6px;">${displayPrice}</span>` : okantPris;
        stationsHtml += `
          <div class="ev-station">
            <div class="ev-station-bar ${speedClass}"></div>
            <div style="flex:1;padding:10px 12px;min-width:0;">
              <div style="display:flex;align-items:flex-start;gap:8px;min-width:0;">
                <div class="ev-rank" style="flex-shrink:0;margin-top:2px;">${i+1}</div>
                <div style="flex:1;min-width:0;">
                  <div class="ev-station-name" style="white-space:normal;line-height:1.35;">${s.name}</div>
                  ${addr}
                  <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-top:6px;">
                    <span class="ev-kw-badge ${kwClass}">⚡ ${Math.round(s.maxEffKw)} kW</span>
                    <span class="ev-connector-tag">${s.connectorType}</span>
                    ${opTag}
                    <span class="ev-dist" style="font-size:.73rem;font-weight:700;color:var(--muted);">${s.distanceKm.toFixed(1)} km</span>
                    ${priceBadgeMob}
                    ${connTag}${timeTag}${parkTag}
                    <button class="ev-fav-btn${favClass}" data-lat="${s.lat}" data-lon="${s.lon}" title="${favTitle}" style="margin-left:auto;">♥</button>
                  </div>
                </div>
              </div>
            </div>
          </div>`;
      } else {
        stationsHtml += `
          <div class="ev-station">
            <div class="ev-station-bar ${speedClass}"></div>
            <div class="ev-station-body">
              <div class="ev-rank">${i+1}</div>
              <div class="ev-station-main">
                <div class="ev-station-name">${s.name}</div>
                ${addr}
              </div>
              <div class="ev-station-right">
                <div class="ev-dist">${s.distanceKm.toFixed(1)} km</div>
                ${priceBadge}
                <button class="ev-fav-btn${favClass}" data-lat="${s.lat}" data-lon="${s.lon}" title="${favTitle}">♥</button>
              </div>
              <div class="ev-station-tags" style="grid-column:2">
                <span class="ev-kw-badge ${kwClass}">⚡ ${Math.round(s.maxEffKw)} kW</span>
                <span class="ev-connector-tag">${s.connectorType}</span>
                ${opTag}
                ${connTag}
                ${timeTag}
                ${parkTag}
              </div>
            </div>
          </div>`;
      }
    });

    /*
     * Stationslistan är hopfälld från start. Öppet läge lever i state och inte i DOM:en:
     * operatörschippen och sorteringen renderar om HELA utdatan, så utan det hade listan
     * fällts ihop mitt under att man filtrerade i den.
     */
    const stationsOpen = !!state.stationsOpen;
    const oppnaEtikett = `Visa ${stations.length} kompatibla stationer inom 15 km`;
    // Ett tomt resultat har TVÅ orsaker och de betyder motsatta saker. Utan besked visades
    // ingenting alls där stationslistan skulle stått — sidan såg färdig ut, och den enda
    // rimliga slutsatsen för den som läser den är att det inte finns laddare i närheten.
    // `sourceError` sätts av backenden BARA när källan fallerade (2026-08-30: OpenChargeMap
    // slutade svara helt — vår tjänst var frisk hela tiden).
    const tomtBesked = stations.length === 0
      ? (data.sourceError
          ? `<div class="ev-status ev-kallfel">⚠️ ${data.sourceError}</div>`
          : '<div class="ev-status">Inga laddstationer som passar bilen inom 15 km. Prova en annan position.</div>')
      : '';
    const stationsSection = tomtBesked || (stationsHtml
      ? `<button class="ev-stations-toggle" id="ev-stations-toggle" aria-expanded="${stationsOpen}"
                 aria-controls="ev-stations-body" data-open-label="${oppnaEtikett}">
           <span aria-hidden="true">⚡</span>
           <span id="ev-stations-toggle-label">${stationsOpen ? 'Dölj stationerna' : oppnaEtikett}</span>
           <span class="ev-chevron" aria-hidden="true">▼</span>
         </button>
         <div id="ev-stations-body" style="display:${stationsOpen ? 'block' : 'none'};">${stationsHtml}</div>`
      : '');

    ut.innerHTML = stationsSection + html;
    state.kartStationer = top;
    evBindStationer(ut);
    evVisaKarta();
  }
  /**
   * Bygger "Visste du att"-kortet. Egen funktion sedan 2026-08-18 for att tipsen ska ga att
   * visa INNAN man valt bil - de statiska fakta behover varken bil eller position, och en
   * tom sida ar ett samre forsta intryck an ett tips.
   *
   * @param funFact AI-genererat fakta ur sokresultatet, eller null fore sokning
   */
  /**
   * Ramar in karusellkorten med den gemensamma rubriken.
   *
   * Egen funktion for att BADA vagarna in ska ge samma rubrik: sokresultatet (dar bade
   * faktakortet och tabellkortet finns) och forstavyn innan man valt bil (dar bara
   * faktakortet finns). Tva kopior hade betytt tva rubriker att glomma vid nasta andring.
   */
  /**
   * Karusellavdelningen — FLIKAR när det finns två karuseller, rubrik när det finns en.
   *
   * <p>Förut låg de två korten staplade, och eftersom de har identisk uppbyggnad betydde det
   * TVÅ prickrader, TVÅ förloppslinjer och TVÅ Paus-knappar under varandra. Kontrollerna tog
   * mer höjd än innehållet, och det gick inte att se vilken Paus som pausade vad.
   *
   * <p>Flikarna ÄR rubriken: en avdelningstitel ovanför två flikar som säger samma sak hade
   * varit ett lager för mycket. Har bara den ena karusellen innehåll — förstavyn, innan man
   * valt bil och sökt — finns ingen flik att välja mellan, och då står den gamla rubriken kvar.
   *
   * <p>Båda panelerna ligger kvar i DOM:en och den inaktiva göms med {@code hidden}. Att bygga
   * om dem vid flikbytet hade nollställt karusellens position och pausläge, alltså straffat
   * den som just pausat för att läsa.
   */
  function carouselArea(tipsHtml, tabellHtml, nyhetsHtml, videoHtml, bastaHtml) {
    const delar = [
      { id: 'tips', ikon: '🧭', etikett: 'Utforska ämnen', html: tipsHtml },
      { id: 'basta', ikon: '🏆', etikett: 'Bästa elbilarna', html: bastaHtml },
      { id: 'tabeller', ikon: '📊', etikett: 'Jämför bilarna', html: tabellHtml },
      { id: 'nyheter', ikon: '📰', etikett: 'Nyheter &amp; siffror', html: nyhetsHtml },
      { id: 'video', ikon: '🎬', etikett: 'Bilvideor', html: videoHtml }
    ].filter(function (d) { return !!d.html; });
    if (!delar.length) return '';

    if (delar.length === 1) {
      return `<div class="ev-carousel-area">
          <div class="ev-carousel-head">
            <div class="ev-carousel-head-icon">${delar[0].ikon}</div>
            <div>
              <div class="ev-carousel-head-title">${delar[0].etikett}</div>
              <div class="ev-carousel-head-sub">Välj ett ämne i kartan</div>
            </div>
          </div>
          ${delar[0].html}
        </div>`;
    }

    const flikar = delar.map(function (d, i) {
      return `<button class="ev-flik${i === 0 ? ' ev-flik-aktiv' : ''}" type="button" role="tab"`
        + ` aria-selected="${i === 0}" aria-controls="ev-flikpanel-${d.id}" data-flik="${d.id}">`
        + `<span aria-hidden="true">${d.ikon}</span> ${d.etikett}</button>`;
    }).join('');
    const paneler = delar.map(function (d, i) {
      return `<div id="ev-flikpanel-${d.id}" role="tabpanel" data-flikpanel="${d.id}"`
        + `${i === 0 ? '' : ' hidden'}>${d.html}</div>`;
    }).join('');

    return `<div class="ev-carousel-area">
        <div class="ev-flikar" role="tablist" aria-label="Tips och tabeller">${flikar}</div>
        ${paneler}
      </div>`;
  }

  /** Ritar om sidan när en källa svarat. Väntar tills startens spinner är borta. */
  function renderTipsOnly() {
    const el = document.getElementById("ev-output");
    if (!el || el.querySelector(':scope > .ev-status')) return;
    renderSida();
  }

  /** "i dag", "i går", "3 dagar sedan" eller "8 dec." ur ett ISO-datum. */
  function evNar(datum) {
    const d = new Date(datum + 'T00:00:00'), nu = new Date();
    if (isNaN(d)) return datum;
    const dagar = Math.round((new Date(nu.getFullYear(), nu.getMonth(), nu.getDate()) - d) / 86400000);
    if (dagar <= 0) return 'i dag';
    if (dagar === 1) return 'i går';
    if (dagar < 7) return dagar + ' dagar sedan';
    return d.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' });
  }

  /**
   * Väggen som videorna, nyheterna och tipsen delar: en ingress, filterknappar och rutnätet.
   * evInitVagg ger den djup och kopplar knapparna.
   *
   * @param grupper gruppen för varje kort; blir en filterknapp var, flest först
   * @param kort    färdig HTML, där varje .ev-vid bär sin grupp i data-kanal
   */
  function evVagg(id, namn, ingress, grupper, kort) {
    const antal = {};
    grupper.forEach(function (g) { antal[g] = (antal[g] || 0) + 1; });
    const knapp = function (grupp, etikett, n, vald) {
      return '<button type="button" class="ev-vid-val" data-vid-kanal="' + esc(grupp) + '" aria-pressed="' + vald + '">'
        + esc(etikett) + ' <span>' + n + '</span></button>';
    };
    return '<div class="ev-vid-vagg" id="' + id + '">'
      + '<div class="ev-vid-ingress">' + ingress + '</div>'
      + '<div class="ev-vid-filter" role="group" aria-label="Filtrera">' + knapp('', 'Alla', grupper.length, true)
      + Object.keys(antal).sort(function (a, b) { return (a === 'Övrigt') - (b === 'Övrigt') || antal[b] - antal[a]; })
          .map(function (g) { return knapp(g, g, antal[g], false); }).join('') + '</div>'
      + '<div class="ev-vid-scen" tabindex="0" role="region" aria-label="' + namn + '"><div class="ev-vid-grid">'
      + kort + '</div></div></div>';
  }

  /** Yttersta elementet på ett kort: en länk när det finns en adress, annars bara en ruta. */
  function evKortskal(grupp, ton, lank, klass, innehall, extra) {
    const attr = ' data-kanal="' + esc(grupp) + '" style="--ton:' + ton + '"' + (extra || '');
    return lank
      ? '<a class="ev-vid ' + klass + '"' + attr + ' href="' + esc(lank) + '" target="_blank" rel="noopener">' + innehall + '</a>'
      : '<div class="ev-vid ' + klass + '"' + attr + '>' + innehall + '</div>';
  }

  /** @param i ämneskartan: { grupp, ton, extra }. Utelämnat i nyhetsfliken, där nyhetens eget ämne gäller. */
  function evNyhetskort(n, i) {
    const IKON = { 'Laddning': '⚡', 'Regler': '⚖️', 'Pris & marknad': '💰', 'Nya bilar': '🚗', 'Tester': '🏁', 'Siffror': '📊' };
    const TON = { 'Laddning': '#22c55e', 'Regler': '#a78bfa', 'Pris & marknad': '#fbbf24', 'Nya bilar': '#38bdf8', 'Tester': '#fb7185', 'Siffror': '#f59e0b' };
    return evKortskal(i ? i.grupp : n.amne, i ? i.ton : TON[n.amne] || '#94a3b8', n.lank, 'ev-nyh' + (n.text ? ' ev-vid-bred' : ''),
      '<span class="ev-vid-kort"><span class="ev-nyh-topp"><span class="ev-nyh-ikon" aria-hidden="true">' + (i ? '📰' : IKON[n.amne] || '📰') + '</span>'
      + '<span class="ev-nyh-amne">' + (i ? 'Nyhet' : esc(n.amne)) + '</span>'
      + (evNar(n.datum) === 'i dag' ? '<span class="ev-nyh-ny">Ny i dag</span>' : '') + '</span>'
      + '<span class="ev-vid-info"><strong class="ev-vid-titel">' + esc(n.rubrik) + '</strong>'
      + (n.text ? '<span class="ev-vid-text">' + esc(n.text) + '</span>' : '') + evBegrepp(n.rubrik + ' ' + (n.text || ''), n.amne)
      + '<span class="ev-vid-meta">' + esc(n.kalla) + ' · ' + esc(evNar(n.datum)) + '</span></span></span>', i && i.extra);
  }

  function evVideokort(v, i) {
    const marke = v.forsaljning ? 'Försäljning' : v.utvald || v.text ? 'Utvald' : '';
    return evKortskal(i ? i.grupp : v.kanal, i ? i.ton : '#3b82f6', 'https://www.youtube.com/watch?v=' + v.id, v.text ? 'ev-vid-bred' : '',
      '<span class="ev-vid-kort"><span class="ev-vid-bild">'
      + '<img src="https://i.ytimg.com/vi/' + v.id + '/mqdefault.jpg" alt="" loading="lazy" decoding="async">'
      + '<span class="ev-vid-play" aria-hidden="true">▶</span>'
      + (marke ? '<span class="ev-vid-marke">' + marke + '</span>' : '') + '</span>'
      + '<span class="ev-vid-info"><strong class="ev-vid-titel">' + esc(v.titel) + '</strong>'
      + (v.text ? '<span class="ev-vid-text">' + esc(v.text) + '</span>' : '')
      + '<span class="ev-vid-meta">' + esc(v.kanal) + (v.kanal === 'Autogefühl' ? ' (på engelska)' : '') + ' · ' + esc(evNar(v.datum)) + '</span></span></span>', i && i.extra);
  }

  /**
   * Bästa elbilarna just nu och bästa budgetelbilarna, per storleksklass. Nattrutinen väljer bilarna
   * ur aktuella tester. Räckvidd, laddeffekt och ungefärligt pris läses ur bildatabasen, så märkena
   * (lägst pris, längst räckvidd ...) räknas fram ur samma siffror som resten av appen.
   */
  function buildBastaHtml() {
    const alla = ((state.basta || {}).bilar || []);
    if (!alla.length) return '';
    const LISTOR = [['basta', 'Bäst just nu', '#fbbf24', 'Bästa '], ['budget', 'Bästa budget', '#22c55e', 'Bästa budget: ']];
    const KLASSER = { 'Minibil': 'minibilarna', 'Småbil': 'småbilarna', 'Kompakt': 'kompakta elbilarna', 'Halvkombi': 'halvkombi', 'Familjebil': 'familjebilarna', 'Stor suv': 'stora suvarna' };
    const IKON = { 'Minibil': '🛵', 'Småbil': '🏙️', 'Kompakt': '🚗', 'Halvkombi': '🚗', 'Familjebil': '👨‍👩‍👧', 'Stor suv': '🏔️' };
    const MAN = ['jan.', 'feb.', 'mars', 'apr.', 'maj', 'juni', 'juli', 'aug.', 'sep.', 'okt.', 'nov.', 'dec.'];
    const rader = alla.map(function (b) {
      const index = (state.cars || []).findIndex(function (c) { return c.name === b.bil; });
      const c = index < 0 ? {} : state.cars[index];
      return { b, index, km: c.rangeKm || 0, kw: c.maxDcKw || 0, pris: b.prisKr || c.priceKr || 0 };
    });
    const storst = function (f) { return Math.max.apply(null, rader.map(f)) || 1; };
    const maxKm = storst(r => r.km), maxKw = storst(r => r.kw), maxPris = storst(r => r.pris);
    const rad = function (namn, varde, del) {
      return varde ? '<span class="ev-bb-rad"><span>' + namn + '</span><b>' + varde + '</b><i style="--w:' + Math.round(del * 100) + '%"></i></span>' : '';
    };

    const grupper = [];
    const html = LISTOR.map(function (l) {
      const egna = rader.filter(r => r.b.lista === l[0]);
      const med = egna.filter(r => r.km && r.kw && r.pris);
      const vinnare = function (f) { return med.length > 1 ? med.reduce((x, y) => f(y) > f(x) ? y : x) : null; };
      const MARKEN = [[vinnare(r => -r.pris), 'Lägst pris'], [vinnare(r => r.km), 'Längst räckvidd'],
        [vinnare(r => r.kw), 'Snabbast laddning'], [vinnare(r => r.km / r.pris), 'Mest räckvidd per krona']];
      return Object.keys(KLASSER).map(function (klass) {
        const bilar = egna.filter(r => r.b.klass === klass);
        if (!bilar.length) return '';
        const rubrik = klass === 'Halvkombi' ? 'Bästa budget: halvkombin' : l[3] + (l[0] === 'basta' && klass === 'Kompakt' ? 'kompakta elbilarna' : KLASSER[klass]);
        return '<div class="ev-vid ev-hel ev-hubb-rubrik" data-kanal="' + l[1] + '" style="--ton:' + l[2] + '"><strong>' + IKON[klass] + ' ' + rubrik + '</strong></div>'
          + bilar.map(function (r) {
            const b = r.b, t = b.testad ? b.testad.split('-') : null;
            grupper.push(l[1]);
            const marken = MARKEN.filter(m => m[0] === r).map(m => '<em>' + m[1] + '</em>').join('');
            return evKortskal(l[1], l[2], null, 'ev-tips ev-bb', '<span class="ev-vid-kort"><span class="ev-vid-info">'
              + '<span class="ev-bb-topp"><strong>' + esc(b.visa) + '</strong>'
              + (b.betyg ? '<span class="ev-bb-betyg" aria-label="Betyg ' + String(b.betyg).replace('.', ',') + ' av 5">★ ' + String(b.betyg).replace('.', ',') + '<small>/5</small></span>' : '') + '</span>'
              + (marken ? '<span class="ev-bb-marken">' + marken + '</span>' : '')
              + '<span class="ev-vid-text">' + esc(b.text) + '</span>'
              + '<span class="ev-bb-siffror">' + rad('Räckvidd (WLTP)', r.km ? r.km + ' km' : '', r.km / maxKm)
              + rad('Snabbladdning', r.kw ? r.kw + ' kW' : '', r.kw / maxKw)
              + rad('Pris', r.pris ? (b.prisKr ? 'från ' : 'ca ') + r.pris.toLocaleString('sv-SE') + ' kr' : '', r.pris / maxPris) + '</span>'
              + '<span class="ev-vid-meta">' + esc(b.kalla) + (t ? ' · ' + MAN[t[1] - 1] + ' ' + t[0] : '') + '</span>'
              + '<span class="ev-bb-fot">' + (b.lank ? '<a href="' + esc(b.lank) + '" target="_blank" rel="noopener">Läs testet</a>' : '')
              + (r.index >= 0 ? '<button type="button" data-valj-bil="' + r.index + '">Välj bilen</button>' : '') + '</span></span></span>');
          }).join('');
      }).join('');
    }).join('');
    return evVagg('ev-bastavagg', 'Bästa elbilarna', 'Bästa elbilarna just nu i varje storlek, och de bästa för den som vill komma billigare undan. '
      + 'Valda ur aktuella tester' + (state.basta.uppdaterad ? ', senast ändrad ' + esc(evNar(state.basta.uppdaterad)) : '') + '. Priser med ”ca” är EU-listpriser.', grupper, html);
  }

  /** Videorna vars id ser ut som ett YouTube-id. Miniatyren byggs av id:t och ingenting annat. */
  function evVideor() {
    return ((state.bilvideor || {}).videor || []).filter(function (v) { return /^[A-Za-z0-9_-]{11}$/.test(v.id); });
  }

  /**
   * Nyheter & siffror (2026-12-19). Överst månadens mest registrerade elbilar, sedan motorpressens
   * elbilsnyheter med nyast först. Förut hette fliken "Vroom: månadens siffror" och visade bara
   * Vrooms två till fyra pressmeddelanden i månaden, ett i taget.
   *
   * Vrooms nyaste pressmeddelande ligger direkt efter topplistan, de äldre på sitt datum: annars
   * hade månadens siffror hamnat sist så fort tidningarna skrivit något.
   *
   * Nyheterna är rubrik och länk, inget mer. Texten är tidningens, och kortet leder dit.
   *
   * Returnerar tom sträng när ingen källa svarat: då finns ingen flik att klicka på.
   * ALLT som kommer utifrån går genom esc().
   */
  function buildNyhetsHtml() {
    const topp = state.vroomTopp;
    const vroom = ((state.vroomNyheter || {}).nyheter || []);
    const press = (state.elbilsnyheter || []).filter(function (n) { return /^https:\/\//.test(n.lank); });
    if (!topp && !vroom.length && !press.length) return '';

    const SIFFROR = 'Siffror';
    const nyhet = function (n) { return { grupp: n.amne, datum: n.datum, html: evNyhetskort(n) }; };

    const kort = [];
    if (topp) {
      // Kvartalsvideon (Q3 2026) räknade bara upp namnen i ordning, och novembers gav antal för två
      // av fem. Då säger rubriken "sålda": kvartalssiffrorna är leveranser, inte nyregistreringar.
      // Den säger ELBILAR fast källan skriver "personbilar", se VroomTopCarsService.
      const medAntal = topp.bilar.every(function (b) { return typeof b.antal === 'number'; });
      const platser = topp.bilar.map(function (b) {
        return '<span class="ev-topp-bil"><span class="ev-topp-plats">' + b.plats + '</span>'
          + '<span><strong>' + esc(b.modell) + '</strong><small>' + esc(b.marke) + '</small></span>'
          + (typeof b.antal === 'number' ? '<b>' + b.antal.toLocaleString('sv-SE') + '</b>' : '') + '</span>';
      }).join('');
      kort.push({ grupp: SIFFROR, html: evKortskal(SIFFROR, '#f59e0b', topp.lank, 'ev-hel ev-topp',
        '<span class="ev-vid-kort"><span class="ev-vid-info"><span class="ev-topp-rubrik">🏆 ' + (medAntal ? 'Mest registrerade' : 'Mest sålda')
        + ' elbilarna · ' + esc(topp.manad) + '</span><span class="ev-topp-lista">' + platser + '</span>'
        + (topp.ingress ? '<span class="ev-vid-text">' + esc(topp.ingress) + '</span>' : '')
        + '<span class="ev-vid-meta">Källa: ' + esc(topp.kalla)
        + (topp.sammanstalltAv ? ', sammanställt av ' + esc(topp.sammanstalltAv) : '')
        + (topp.lank ? ' · se genomgången' : '') + '</span></span></span>') });
    }
    const siffror = vroom.map(function (n) {
      return nyhet({ rubrik: n.rubrik, text: n.sammanfattning, lank: n.lank, datum: n.datum, kalla: 'Vroom', amne: SIFFROR });
    });
    kort.push.apply(kort, siffror.slice(0, 1));
    kort.push.apply(kort, press.map(nyhet).concat(siffror.slice(1))
      .sort(function (a, b) { return b.datum.localeCompare(a.datum); }));

    const idag = press.filter(function (n) { return evNar(n.datum) === 'i dag'; }).length;
    return evVagg('ev-nyhetsvagg', 'Elbilsnyheter',
      (idag ? '<strong>' + idag + (idag === 1 ? ' ny' : ' nya') + ' i dag.</strong> ' : '')
      + 'Elbilsnyheter från motorpressen och månadens siffror från Vroom. Klicka på ett kort för att läsa hos källan.',
      kort.map(function (k) { return k.grupp; }), kort.map(function (k) { return k.html; }).join(''));
  }

  /**
   * Videoväggen (2026-12-19): de senaste klippen från svenska bilkanaler i ett rutnät med djup,
   * upp till 50 åt gången. Förut var det en karusell med ett klipp i taget, och med så många hade
   * prickraden blivit längre än kortet.
   *
   * Korten ligger på datum med nyast först. Det nattrutinen lyft fram bär en egen textrad och tar
   * två platser i bredd. Lutningen sätts av evInitVagg; utan den, eller för den som valt
   * mindre rörelse, är väggen ett vanligt rutnät.
   *
   * Miniatyren byggs av video-id:t och ingenting annat, och id:t måste se ut som ett
   * YouTube-id: en adress ur svaret hamnar aldrig rakt i src.
   */
  function buildVideoHtml() {
    const videor = evVideor();
    if (!videor.length) return '';

    return evVagg('ev-videovagg', 'Bilvideor', 'De senaste klippen från svenska bilkanaler. Nya hämtas varje dag.',
      videor.map(function (v) { return v.kanal; }), videor.map(function (v) { return evVideokort(v); }).join(''));
  }

  /** Ett litet stapeldiagram: [[namn, värde], ...] i samma enhet. Längsta stapeln är det största värdet. */
  function evStaplar(rader, enhet) {
    const max = Math.max.apply(null, rader.map(function (r) { return r[1]; }));
    return '<span class="ev-st">' + rader.map(function (r) {
      return '<span class="ev-st-rad"><span>' + esc(r[0]) + '</span><b>' + r[1].toLocaleString('sv-SE') + ' ' + esc(enhet) + '</b>'
        + '<span class="ev-st-bar"><i style="width:' + Math.max(3, r[1] / max * 100).toFixed(1) + '%"></i></span></span>';
    }).join('') + '</span>';
  }

  /**
   * Begreppet bakom rubriken som en bild i tre steg (2026-12-19). Första träffen vinner, så det
   * smala står före det breda; sist avgör ämnet, så att varje kort får en bild.
   *
   * Bilden förklarar ORDET, inte artikeln: vi har bara läst rubriken. Därför står "Begreppet"
   * på den, och inget i stegen får påstå något om bilen eller händelsen i texten.
   */
  function evBegrepp(text, amne) {
    const t = text.replace(/<[^>]*>/g, '');
    const B = {
      hyra: ['Privatleasing', ['📝', 'Du hyr bilen'], ['📅', 'Fast kostnad per månad'], ['↩️', 'Lämnas tillbaka']],
      forarstod: ['Förarstöd', ['🚗', 'Bilen hjälper till'], ['👀', 'Du håller uppsikt'], ['⚖️', 'Du har ansvaret']],
      hemma: ['Laddning hemma', ['🌙', 'Sätt i på kvällen'], ['💰', 'Laddar när elen är billig'], ['🔋', 'Full på morgonen']],
      v2h: ['Bilen som reservkraft', ['🔋', 'Ström i bilen'], ['🔌', 'Ut ur bilen'], ['🏠', 'Till hus och prylar']],
      broms: ['Motorbroms', ['🦶', 'Du släpper gasen'], ['🌀', 'Motorn bromsar'], ['🔋', 'Batteriet laddas']],
      tolv: ['12-voltsbatteriet', ['🪫', 'Det lilla tar slut'], ['😴', 'Bilen vaknar inte'], ['🔒', 'Går inte att ladda']],
      garanti: ['Fel på bilen', ['🔧', 'Anmäl till säljaren'], ['🛠️', 'Säljaren får laga'], ['🚗', 'Annars byte eller pengar']],
      aterkall: ['Återkallelse', ['⚠️', 'Ett fel hittas'], ['✉️', 'Ägaren kallas in'], ['🛠️', 'Lagas gratis']],
      vatten: ['Vattenskadad elbil', ['🌊', 'Vatten i batteriet'], ['⚡', 'Risk för kortslutning'], ['🔍', 'Kolla historiken']],
      hybrid: ['Laddhybrid', ['🔋', 'Litet batteri'], ['🏙️', 'El på korta resor'], ['⛽', 'Bensin på långa']],
      hk: ['Hästkrafter och kW', ['🐎', '136 hästkrafter'], ['🟰', 'är lika med'], ['⚡', '100 kW']],
      kurva: ['Laddkurvan', ['🚀', 'Snabbast i början'], ['📉', 'Saktar in'], ['🐢', 'Långsam efter 80 %']],
      wltp: ['Räckvidd enligt WLTP', ['🧪', 'Mäts i labb'], ['🛣️', 'Motorväg drar mer'], ['❄️', 'Kyla drar mer']],
      last: ['Luftmotstånd', ['🧳', 'Last på taket'], ['💨', 'Mer motvind'], ['📉', 'Kortare räckvidd']],
      ccs: ['Laddkontakten CCS', ['🚗', 'Nästan alla elbilar'], ['🔌', 'Samma kontakt'], ['⚡', 'Många laddnätverk']],
      natverk: ['Laddnätverk', ['📱', 'Starta i appen'], ['🔌', 'Ladda bilen'], ['🧾', 'Betala per kWh']],
      batteri: ['Batteriet', ['⚡', 'Ström in'], ['🔋', 'Lagras som kWh'], ['🛣️', 'Blir till mil']],
      rackvidd: ['Så räknas räckvidd', ['🔋', '60 kWh batteri'], ['➗', '2 kWh per mil'], ['🛣️', '30 mil']],
      snabb: ['Snabbladdning', ['🔌', 'Kör fram vid 10 %'], ['☕', 'Ta en paus'], ['🔋', 'Kör vid 80 %']],
      utslapp: ['EU:s utsläppsmål', ['🏭', 'Alla sålda bilar'], ['🌫️', 'Snittet av koldioxid'], ['💶', 'Böter om det är för högt']],
      godkand: ['Typgodkännande', ['🧪', 'Modellen provas'], ['✅', 'Den godkänns'], ['🛣️', 'Får säljas']],
      krock: ['Krocktest', ['💥', 'Bilen krockas'], ['📊', 'Skyddet mäts'], ['⭐', 'Betyg i stjärnor']],
      lager: ['När bilar blir osålda', ['🏭', 'Fler bilar än köpare'], ['🅿️', 'Lagren växer'], ['🏷️', 'Pris eller takt sänks']],
      reg: ['Nyregistrering', ['🤝', 'Bilen säljs ny'], ['📋', 'Den registreras'], ['📊', 'Räknas i statistiken']],
      varde: ['Värdetapp', ['✨', 'Ny bil, högt pris'], ['📉', 'Faller mest först'], ['🚙', 'Begagnad blir billigare']],
      spot: ['Elpriset', ['🕐', 'Nytt pris varje kvart'], ['🌙', 'Ofta lägst på natten'], ['🔌', 'Ladda då']],
      programvara: ['Uppdatering på distans', ['📡', 'Ny programvara'], ['🚗', 'Hämtas av bilen'], ['✨', 'Nya funktioner']],
      prov: ['Så testas en elbil', ['🛣️', 'Räckvidd'], ['⚡', 'Laddtid'], ['📊', 'Förbrukning']],
      ny: ['Från premiär till väg', ['🎬', 'Bilen visas'], ['📝', 'Går att beställa'], ['🚚', 'Levereras']],
      kostnad: ['Vad en elbil kostar', ['📉', 'Värdetapp'], ['⚡', 'El'], ['🧾', 'Skatt och försäkring']],
      regel: ['Så blir en regel till', ['💡', 'Förslag'], ['🗳️', 'Beslut'], ['📜', 'Börjar gälla']],
      elbil: ['Så fungerar en elbil', ['🔋', 'Batteriet ger ström'], ['🌀', 'Motorn snurrar'], ['🛞', 'Hjulen drivs']]
    };
    const REGLER = [
      [/leas|per månad|kr\/mån|med insats/i, 'hyra'], [/rattlös|robotaxi|självkör|förarstöd|autopilot|assisterad/i, 'forarstod'],
      [/V2[LHG]|dubbelriktad|reservkraft/, 'v2h'], [/motorbroms|B-läget|en pedal/i, 'broms'], [/12-volt/i, 'tolv'],
      [/översvämm|vattenskad/i, 'vatten'], [/återkall/i, 'aterkall'], [/på verkstad|reklam(?:era|ation)/i, 'garanti'],
      [/krocktest/i, 'krock'], [/utsläpp/i, 'utslapp'], [/godkänn/i, 'godkand'],
      [/laddhybrid|bensinhybrid|\biV\b|\bT8\b/i, 'hybrid'],
      [/osåld|lagermiss|lagret|stänger .*fabrik|julstopp/i, 'lager'],
      [/taktält|takbox|taklast/i, 'last'], [/laddkurva|från 10 (?:%|till)|10 till 80|toppeffekt/i, 'kurva'],
      [/laddar? hemma|laddbox|hemmaladd|hushållsuttag/i, 'hemma'], [/\bhk\b|hästkraft|hästar/i, 'hk'],
      [/CCS/, 'ccs'], [/laddnätverk|laddpunkt/i, 'natverk'], [/spotpris|elpris/i, 'spot'],
      [/WLTP/, 'wltp'], [/förbrukning|räckvidd|\d mil\b/i, 'rackvidd'], [/snabbladd|supercharger|laddstopp/i, 'snabb'],
      [/batteri/i, 'batteri'], [/begagna|andrahand/i, 'varde'], [/nyregistr|mest såld|försälj|personbilar/i, 'reg'],
      [/uppdater|nya funktioner|mjukvara|programvara/i, 'programvara'], [/premiär|entré|släpper|avslöj|lanser/i, 'ny'], [/\btest|provkör/i, 'prov']
    ];
    const AMNE = { 'Räckvidd & batteri': 'batteri', 'Pris & bransch': 'kostnad', 'Nya bilar & tester': 'ny', 'Regler & skatt': 'regel', 'Säkerhet & fel': 'garanti',
      'Laddning': 'snabb', 'Regler': 'regel', 'Pris & marknad': 'kostnad', 'Nya bilar': 'ny', 'Tester': 'prov' };
    const traff = REGLER.find(function (r) { return r[0].test(t); });
    const b = B[traff ? traff[1] : AMNE[amne] || 'elbil'];
    return '<span class="ev-bg"><span class="ev-bg-namn">Begreppet: <strong>' + b[0] + '</strong></span><span class="ev-bg-steg">'
      + b.slice(1).map(function (x) { return '<span class="ev-bg-ruta"><i aria-hidden="true">' + x[0] + '</i>' + x[1] + '</span>'; })
          .join('<span class="ev-bg-pil" aria-hidden="true">›</span>') + '</span></span>';
  }

  /**
   * Tanka eller ladda, räknat i väntetid på ett år (2026-12-19, på användarens begäran efter
   * EV-olutions video). Uträkningen är vår egen med svenska mått: deras siffror gäller Kanada, och
   * ur videon är bara titel, beskrivning och kapitel lästa. Antagandena står på kortet.
   */
  function buildTankaLadda() {
    const MIL = 1500, LITER_PER_MIL = 0.7, TANK = 40, STOPP_MIN = 6, KWH_PER_MIL = 2, SNITT_KW = 100;
    const timmar = function (x) { return Math.round(x * 10) / 10; };
    const ladda = function (andel) { return timmar(MIL * andel * KWH_PER_MIL / SNITT_KW); };
    return '<a class="ev-vid ev-tips ev-hel ev-tl" data-kanal="Laddning" style="--ton:#22c55e" href="https://www.youtube.com/watch?v=e4icTcRke9s" target="_blank" rel="noopener"><span class="ev-vid-kort">'
      + '<span class="ev-nyh-topp"><span class="ev-nyh-ikon" aria-hidden="true">⏱️</span><span class="ev-nyh-amne">Tanka eller ladda? Så länge väntar du på ett år</span></span>'
      + '<span class="ev-vid-info">'
      + evStaplar([['⛽ Bensinbil', timmar(MIL * LITER_PER_MIL / TANK * STOPP_MIN / 60)], ['🏠 Elbil som laddas hemma, snabbladdar var tionde mil', ladda(0.1)],
          ['🔌 Elbil som bara snabbladdar', ladda(1)]], 'timmar')
      + '<span class="ev-tips-text">Den som kan ladda hemma väntar ungefär lika länge som den som tankar. Bilen laddar ju medan du sover. Utan laddning hemma eller på jobbet blir väntan mycket längre.</span>'
      + '<span class="ev-vid-meta"><span>Vårt räkneexempel: ' + MIL.toLocaleString('sv-SE') + ' mil om året. Bensin: 0,7 liter per mil, ' + TANK + ' liter per stopp, ' + STOPP_MIN
      + ' minuter per stopp. El: ' + KWH_PER_MIL + ' kWh per mil, ' + SNITT_KW + ' kW i snitt. EV-olution räknade på sina egna kvitton: 39 timmar snabbladdning på sju år med två elbilar (video på engelska).</span>'
      + '<span class="ev-tips-lank">Se videon</span></span></span></span></a>';
  }

  /**
   * Bildguiden kW mot kWh (2026-12-19): batteriet är hinken och laddaren är kranen. Enheterna
   * blandas ihop jämt, och resten av appen går inte att läsa utan dem.
   *
   * Tiderna räknas fram ur BATTERI, så att exemplet alltid går ihop med förklaringen ovanför.
   * De är rena divisioner; att snabbladdningen bromsar in mot fullt batteri står i foten.
   */
  function buildKwGuide() {
    const BATTERI = 60;
    const tid = function (kw) {
      const h = BATTERI / kw;
      return h < 1 ? Math.round(h * 60) + ' min' : h.toLocaleString('sv-SE', { maximumFractionDigits: h < 10 ? 1 : 0 }) + ' tim';
    };
    const rad = function (namn, kw, fart) {
      return '<span class="ev-kw-rad"><span>' + namn + '</span><b>' + kw.toLocaleString('sv-SE') + ' kW</b>'
        + '<span class="ev-kw-stapel"><i style="animation-duration:' + fart + 's"></i></span><strong>' + tid(kw) + '</strong></span>';
    };
    return '<div class="ev-vid ev-tips ev-hel ev-kw" data-kanal="Laddning" style="--ton:#22c55e"><span class="ev-vid-kort">'
      + '<span class="ev-nyh-topp"><span class="ev-nyh-ikon" aria-hidden="true">📘</span><span class="ev-nyh-amne">kW eller kWh? Så hänger det ihop</span></span>'
      + '<span class="ev-vid-info"><span class="ev-kw-par">'
      + '<span class="ev-kw-del"><svg viewBox="0 0 120 92" role="img" aria-label="En kran som det rinner ström ur">'
      + '<path d="M8 20h52a20 20 0 0 1 20 20v8H62v-6a6 6 0 0 0-6-6H8z" fill="#38bdf8"/><rect x="28" y="8" width="26" height="7" rx="3.5" fill="#7dd3fc"/>'
      + '<rect x="38" y="12" width="6" height="10" fill="#7dd3fc"/><rect x="58" y="47" width="26" height="6" rx="3" fill="#7dd3fc"/>'
      + '<path class="ev-kw-flode" d="M71 56v34" stroke="#fde047" stroke-width="9" stroke-dasharray="9 5" fill="none"/></svg>'
      + '<span><strong class="ev-kw-enhet" style="color:#7dd3fc">kW</strong><b>Hur snabbt det laddar</b>'
      + '<small>Som en kran. Fler kW betyder att strömmen rinner in snabbare.</small></span></span>'
      + '<span class="ev-kw-del"><svg viewBox="0 0 120 92" role="img" aria-label="Ett batteri som fylls">'
      + '<rect x="6" y="20" width="98" height="54" rx="9" fill="none" stroke="#86efac" stroke-width="5"/><rect x="106" y="37" width="9" height="20" rx="3" fill="#86efac"/>'
      + '<rect class="ev-kw-fyll" x="13" y="27" width="84" height="40" rx="4" fill="#22c55e"/>'
      + '<text x="55" y="53" text-anchor="middle" font-size="17" font-weight="700" fill="#fff">' + BATTERI + ' kWh</text></svg>'
      + '<span><strong class="ev-kw-enhet" style="color:#86efac">kWh</strong><b>Hur mycket batteriet rymmer</b>'
      + '<small>Som en hink. Fler kWh betyder att bilen kommer längre på en laddning.</small></span></span></span>'
      + '<span class="ev-kw-formel"><b style="color:#86efac">kWh</b> ÷ <b style="color:#7dd3fc">kW</b> = timmar. Så lång tid tar det att fylla ' + BATTERI + ' kWh:</span>'
      + '<span class="ev-kw-rader">' + rad('Laddbox hemma', 11, 6) + rad('Snabbladdare', 150, 1.6) + '</span>'
      + '<span class="ev-vid-meta">Räknat på full effekt hela vägen. I verkligheten tar det längre tid, för laddningen saktar in när batteriet börjar bli fullt.</span>'
      + '</span></span></div>';
  }

  /** Bilen som är vald i appen, eller null. */
  function evBil() {
    return state.carIndex != null && state.cars && state.cars[state.carIndex] || null;
  }

  /**
   * Närmaste snabbladdaren: ur sökningen om man gjort en, annars den som /api/charging-price
   * gav för positionen. Den räcker för tid och kostnad, och kostar varken stationslista eller AI.
   */
  function evSnabbladdare() {
    const d = state.lastData || {}, n = state.narmastLaddare, har = d.nearestDc && d.nearestDc.maxEffKw > 0 ? d.nearestDc : null;
    return har || (d.stations || []).filter(function (s) { return s.connectorType.includes('DC') && s.maxEffKw > 0; })
        .sort(function (a, b) { return a.distanceKm - b.distanceKm; })[0]
      || (n && n.namn && n.kw ? { name: n.namn, distanceKm: n.km, maxEffKw: n.kw, connectorType: 'DC', chargepricePerKwh: n.kr.toFixed(2).replace('.', ',') + ' kr/kWh' } : null);
  }

  /** "27 min", "5 tim 30 min" eller, från tio timmar, "29 tim". */
  function evTid(min) {
    if (min < 60) return min + ' min';
    if (min >= 600) return Math.round(min / 60) + ' tim';
    return Math.floor(min / 60) + ' tim' + (min % 60 ? ' ' + min % 60 + ' min' : '');
  }

  /**
   * Sätten bilen går att ladda på, med tid och kostnad för den valda laddningen. En bil som inte
   * kan snabbladda får inga snabbladdare, och "bilens max" finns bara när den närmaste är svagare.
   *
   * Raden för en vanlig publik laddare finns alltid (2026-12-22), även innan någon hittats.
   *
   * @param pris { hemma, publik, snitt } i kr/kWh; null betyder okänt
   * @param ac evPublikLaddare(), eller null
   */
  function evLaddSatt(bil, fran, till, dc, pris, ac) {
    const kwh = bil.batteryKwh * (till - fran) / 100, box = Math.min(11, bil.maxAcKw || 11);
    const stolpe = ac ? ac.kw : 22, publikKw = Math.min(stolpe, bil.maxAcKw || 11);
    const kr = function (p) { return p != null ? Math.round(kwh * p) : null; };
    const lista = [
      { id: 'box', ikon: '🏠', namn: 'Laddbox hemma', kw: box, min: Math.round(kwh / box * 60), kr: kr(pris.hemma), hemma: true },
      { id: 'publik', ikon: '🔌', namn: 'Publik laddare ' + stolpe + ' kW', kw: publikKw, min: Math.round(kwh / publikKw * 60), kr: kr(ac ? ac.kr : null),
        info: ac ? ac.namn + ', ' + ac.km.toFixed(1).replace('.', ',') + ' km · ' + ac.kr.toFixed(2).replace('.', ',') + ' kr/kWh' : null }
    ];
    if (bil.maxDcKw > 0) {
      const tid = function (kw) { return dcLaddtidMin(bil.batteryKwh, fran, till, bil.maxDcKw, kw).min; };
      if (dc) lista.push({ id: 'snabb', ikon: '⚡', namn: 'Närmaste snabbladdare', kw: Math.min(bil.maxDcKw, dc.maxEffKw), min: tid(dc.maxEffKw), kr: kr(pris.publik) });
      if (!dc || bil.maxDcKw > dc.maxEffKw * 1.1) lista.push({ id: 'max', ikon: '🚀', namn: 'Bilens max', kw: bil.maxDcKw, min: tid(null), kr: kr(pris.snitt) });
    }
    return lista;
  }

  /**
   * Tips uträknade för den valda bilen. Allt kommer ur bilens egna mått, samma laddkurva som
   * kalkylatorn och samma elpris som elprisvyn, så att inget tips säger emot en siffra ovanför.
   */
  function evBilTips(bil, pris, milPerAr) {
    const b = bil.batteryKwh, mil = verkligaMil(bil.rangeKm), ac = Math.min(11, bil.maxAcKw || 11), tips = [];
    const t = function (n) { return n.toLocaleString('sv-SE', { maximumFractionDigits: 1 }); };
    if (bil.maxDcKw > 0) {
      const forst = dcLaddtidMin(b, 10, 80, bil.maxDcKw, null).min, sist = dcLaddtidMin(b, 80, 100, bil.maxDcKw, null).min;
      tips.push({ scen: 'kurva', kurva: LADDKURVA.map(function (d) { return [d[0], d[1], bil.maxDcKw * d[2]]; }), ikon: '🛑', ton: '#22c55e', rubrik: 'Sluta snabbladda vid 80 %',
        text: 'Dra ur sladden vid 80 % och kör vidare, om du inte behöver fullt batteri för att komma fram. De sista 20 procenten tar ' + (sist >= forst ? 'längre tid än' : 'nästan lika lång tid som') + ' hela vägen från 10 till 80 %.',
        stapel: ['min', [['10 till 80 %', forst], ['80 till 100 %', sist]]] });
      // Nästa steg är bara med om bilen klarar mer än det förra: då blir stoppet kortare.
      const steg = [50, 150, 350].filter(function (kw, i, alla) { return !i || alla[i - 1] < bil.maxDcKw; });
      const nog = steg[steg.length - 1];
      tips.push({ scen: 'lopp', ikon: '⚡', ton: '#38bdf8', rubrik: 'Välj en laddare på ' + nog + ' kW',
        text: 'Bilen tar emot högst ' + t(bil.maxDcKw) + ' kW. ' + (nog < 350 ? 'En starkare laddare gör inte stoppet kortare.' : 'På en svagare laddare blir stoppet längre.')
          + ' Så lång tid tar 10 till 80 %:',
        stapel: ['min', steg.map(function (kw) { return [kw + ' kW', dcLaddtidMin(b, 10, 80, bil.maxDcKw, kw).min]; })] });
    }
    if (mil) {
      const natt = function (kw) { return Math.round(Math.min(1, kw * 8 / b) * mil); };
      tips.push({ scen: 'natt', ikon: '🌙', ton: '#a78bfa', rubrik: 'En natt hemma räcker långt',
        text: 'Så många mil får du på åtta timmar. ' + (bil.maxAcKw > 11 ? 'Bilen klarar ' + t(bil.maxAcKw) + ' kW, men över en natt räcker 11 kW.'
          : 'Bilen tar högst ' + t(bil.maxAcKw || 11) + ' kW hemma, så en starkare box hjälper inte.'),
        stapel: ['mil', [['Laddbox ' + t(ac) + ' kW', natt(ac)], ['Fullt batteri', mil]]] });
      tips.push({ scen: 'vinter', omrade: 'rackvidd', ikon: '❄️', ton: '#7dd3fc', rubrik: 'Räkna med mindre på vintern', text: 'Kyla tar 20 till 40 % av räckvidden. Värm bilen medan den sitter i laddaren.',
        stapel: ['mil', [['Sommar', mil], ['Kall dag, bäst', Math.round(mil * 0.8)], ['Kall dag, sämst', Math.round(mil * 0.6)]]] });
      if (milPerAr > 0) {
        const kwhManad = milPerAr / 12 * b / mil, rader = [];
        if (pris.hemma != null) rader.push(['Hemma', Math.round(kwhManad * pris.hemma)]);
        if (pris.publik > 0 || pris.snitt > 0) rader.push(['Snabbladdare', Math.round(kwhManad * (pris.publik || pris.snitt))]);
        if (rader.length) tips.push({ scen: 'spara', ikon: '💰', ton: '#fbbf24', rubrik: 'Elen per månad',
          text: 'Räknat på ' + milPerAr.toLocaleString('sv-SE') + ' mil om året, ungefär ' + Math.round(kwhManad) + ' kWh i månaden. Ändra körsträckan högst upp.',
          stapel: ['kr', rader] });
      }
      if (pris.bensin > 0 && pris.liter > 0 && pris.hemma != null) tips.push({ scen: 'vag', ikon: '⚖️', ton: '#fb7185', rubrik: 'Bensin eller el?',
        text: 'En mil med en bensinbil som drar ' + t(pris.liter) + ' liter, mot en mil med den här bilen laddad hemma.',
        stapel: ['kr per mil', [['Bensin', pris.liter * pris.bensin], ['El hemma', b / mil * pris.hemma]]] });
    }
    return tips;
  }

  /**
   * "När lönar det sig att byta till elbil?" (2026-12-22, på användarens begäran). Räknar bara på drivmedlet,
   * för skatt, försäkring och service skiljer sig för mycket mellan bilar.
   * @param v liter (bensin per mil), bensin (kr/l), kwhMil, hemma och publik (kr/kWh, publik kan saknas), mil (per år), kostnad (vad bytet kostar, 0 är ett svar och null är tomt), premie (elbilspremien, dras av)
   * @return gränserna i kr per liter där elen blir billigare, besparingen per år, återbetalningstiden och ETS2:s påslag
   */
  function evBytaRakna(v) {
    if (!(v.liter > 0) || !(v.kwhMil > 0) || !(v.hemma >= 0)) return null;
    const spar = v.bensin > 0 && v.mil > 0 ? Math.round((v.liter * v.bensin - v.kwhMil * v.hemma) * v.mil) : null;
    return { gransHemma: v.kwhMil * v.hemma / v.liter, gransPublik: v.publik > 0 ? v.kwhMil * v.publik / v.liter : null, spar: spar,
      sparPublik: spar != null && v.publik > 0 ? Math.round((v.liter * v.bensin - v.kwhMil * v.publik) * v.mil) : null,
      ar: v.kostnad != null && v.kostnad >= 0 && spar > 0 ? Math.max(0, v.kostnad - (v.premie || 0)) / spar : null, ets: v.mil > 0 ? Math.round(v.liter * v.mil * ETS2_KR_PER_LITER) : null };
  }
  /** Det besökaren skrivit i rutan. Sparas i webbläsaren, så att det står kvar nästa gång. */
  function evBytaVal() {
    if (!state.byta) {
      let s = null;
      try { s = JSON.parse(localStorage.getItem('ev-byta') || 'null'); } catch (e) {}
      state.byta = Object.assign({ liter: 0.6, bensin: null, kostnad: null, premie: 0 }, s && typeof s === 'object' ? s : {});
    }
    return state.byta;
  }
  /** Bensinpriset: det man skrivit själv, annars dagens snittpris från Bilresa. Null tills det hämtats. */
  function evBensinpris() { const v = evBytaVal(); return v.bensin > 0 ? v.bensin : state.bensinpris || null; }

  const EV_BYTA_BIL = '<svg viewBox="0 0 64 30" aria-hidden="true"><path d="M4 23v-6q1-4 8-5l9-8q2-2 5-2h13q4 0 7 3l7 7q8 1 8 6v5z" fill="currentColor"/><path d="M19 12l6-6q1-1 3-1h3v7zM34 5h5q2 0 4 2l5 5H34z" fill="#0b1426"/><circle cx="17" cy="23" r="5.5" fill="#0b1426" stroke="#e2e8f0" stroke-width="2"/><circle cx="48" cy="23" r="5.5" fill="#0b1426" stroke="#e2e8f0" stroke-width="2"/></svg>';
  // ===== LÄNK TILL BILRESA BÖRJAR =====
  /**
   * Direktlänk till bränslekostnadssidan (2026-12-30, på användarens begäran): vad man sparar per år med
   * elbilen mot en Skoda Kamiq 1.0 TSI 110 hk DSG, 2021 års modell. Utan vald bil gäller MG5 Long Range.
   * Kalkylatorn räknar på sin egen förbrukning för bilen och tar motkwh bara när den inte har bilen.
   *
   * @param resa {start, dest, km, retur}: då gäller länken en resa i stället för ett år
   */
  function evBilresaLank(bil, kwhMil, mil, bensin, resa) {
    const p = new URLSearchParams();
    if (resa) {
      p.set('start', resa.start);
      p.set('dest', resa.dest);
      if (resa.km > 0) p.set('mil', String(Math.round(resa.km) / 10));
      if (resa.retur) p.set('retur', '1');
    } else p.set('ar', String(mil >= 50 && mil <= 20000 ? Math.round(mil) : 1500));
    p.set('mode', 'bensin');
    p.set('bil', 'Skoda Kamiq 1.0 TSI 110 hk DSG');
    if (bensin > 0) p.set('pris', bensin.toFixed(2));
    p.set('mot', bil ? bil.name : 'MG5 Long Range');
    p.set('motkwh', (bil && kwhMil > 0 ? kwhMil : 1.68).toFixed(2));
    return 'https://elitrobban.se/branslekostnad-berakning/#bc=' + p.toString();
  }
  // ===== LÄNK TILL BILRESA SLUTAR =====

  /** Samma länk för en resa, med den valda bilen och dagens bensinpris. */
  function evResaLank(resa) {
    const bil = evBil(), mil = bil ? verkligaMil(bil.rangeKm) : null;
    return evBilresaLank(bil, mil ? bil.batteryKwh / mil : null, null, evBensinpris(), resa);
  }

  /**
   * "Resekostnad" (2026-12-30): bränslekostnadssidan som en egen planet i den valda bilens system, i stället
   * för reklamrutan som låg längst ner på WordPress-sidan. En resa eller ett helt år, elbilen mot en bensinbil.
   */
  function buildResekostnad(bil) {
    const v = state.resa = state.resa || {}, namn = esc(bil ? bil.name : 'MG5 Long Range');
    const falt = function (id, etikett, varde, ex) {
      return '<label><span>' + etikett + '</span><span class="ev-byta-falt"><input type="text" required maxlength="80" autocomplete="off" data-resa="' + id + '" value="' + esc(varde || '') + '" placeholder="' + ex + '"></span></label>';
    };
    return '<div class="ev-lad ev-resekostnad" data-verktyg="Resekostnad" hidden>'
      + '<div class="ev-lad-huvud"><strong>Vad kostar det att köra ' + namn + '?</strong><span>Jämför elen med bensinen, för en resa eller ett helt år.' + (bil ? '' : ' Välj en elbil överst på sidan för att räkna på en annan.') + '</span></div>'
      + '<form class="ev-resa-form"><strong>🧭 En resa</strong><div class="ev-byta-in">' + falt('start', 'Från', v.start == null ? state.city : v.start, 't.ex. Kungsbacka') + falt('dest', 'Till', v.dest, 't.ex. Stockholm') + '</div>'
      + '<label class="ev-resa-retur"><input type="checkbox" data-resa="retur"' + (v.retur ? ' checked' : '') + '>Tur och retur</label>'
      + '<button type="submit" class="ev-byta-ga">Räkna ut resan<em aria-hidden="true">→</em></button></form>'
      + '<div class="ev-resa-ar"><strong>📅 Ett helt år</strong><a class="ev-byta-bilresa" href="https://elitrobban.se/branslekostnad-berakning/"></a></div></div>';
  }
  document.addEventListener('input', function (e) {
    const id = e.target && e.target.dataset && e.target.dataset.resa;
    if (id) (state.resa = state.resa || {})[id] = id === 'retur' ? e.target.checked : e.target.value;
  });
  document.addEventListener('submit', function (e) {
    if (!e.target.matches || !e.target.matches('.ev-resa-form')) return;
    e.preventDefault();
    const hamta = function (id) { return e.target.querySelector('[data-resa="' + id + '"]'); };
    const start = hamta('start').value.trim(), dest = hamta('dest').value.trim();
    if (start && dest) location.href = evResaLank({ start: start, dest: dest, retur: hamta('retur').checked });
  });

  /** Rutan finns på laddsidan och i det allmänna; evBytaRita fyller i alla som syns. */
  function buildByta() {
    const falt = function (id, etikett, enhet, ex) {
      return '<label><span>' + etikett + '</span><span class="ev-byta-falt"><input type="text" inputmode="decimal" autocomplete="off" data-byta="' + id + '" placeholder="' + ex + '"><em>' + enhet + '</em></span></label>';
    };
    return '<div class="ev-byta"><strong class="ev-byta-rubrik"><i aria-hidden="true">🔁</i><span>När lönar det sig att byta till elbil?</span></strong>'
      + '<div class="ev-byta-hero"><p class="ev-byta-dom" aria-live="polite" hidden></p><div class="ev-byta-ut"></div></div>'
      + '<div class="ev-byta-ruta"><strong class="ev-byta-del">Räkna på din bil</strong><div class="ev-byta-in">' + falt('liter', 'Bilen drar', 'l/mil', '0,6') + falt('bensin', 'Bensinpris', 'kr/l', 'hämtas') + '</div>'
      + '<details class="ev-byta-mer"><summary>Lägg till vad bytet kostar och elbilspremien</summary><div class="ev-byta-in">' + falt('kostnad', 'Vad bytet kostar dig', 'kr', 'valfritt') + '</div>'
      + '<div class="ev-byta-premie" role="group" aria-label="Elbilspremie"><span>Elbilspremie från staten</span>' + ELBILSPREMIE.map(function (p) {
        return '<button type="button" data-byta-premie="' + p[0] + '" aria-pressed="false"><b>' + p[1] + '</b>' + (p[2] ? '<small>' + p[2] + '</small>' : '') + '</button>'; }).join('') + '</div></details></div>'
      + '<div class="ev-byta-ruta ev-byta-dra" hidden><strong class="ev-byta-del">Om bensinpriset ändras</strong><p class="ev-byta-pris"></p><div class="ev-byta-matare"><div class="ev-byta-bild"></div><input type="range" min="0" max="30" step="0.1" data-byta-dra aria-label="Bensinpris i kronor per liter"></div><ul class="ev-byta-zoner"></ul>'
      + '<div class="ev-byta-snabb" role="group" aria-label="Prova ett bensinpris"><span>Dra i pricken, eller prova</span><button type="button" data-byta-pris="i dag">I dag</button><button type="button" data-byta-pris="2028">EU-avgift 2028</button><button type="button" data-byta-pris="25">25 kr</button></div></div>'
      + '<div class="ev-byta-tid"></div><a class="ev-byta-bilresa" href="https://elitrobban.se/branslekostnad-berakning/"></a><div class="ev-byta-info"></div></div>';
  }

  /** Skalan i rutan: från vilket bensinpris elen är billigare, och var priset ligger i dag. */
  function evBytaMax(r, bensin) { return Math.max(30, Math.ceil(Math.max(r.gransHemma, r.gransPublik || 0, (bensin || 0) + ETS2_KR_PER_LITER) * 1.12 / 5) * 5); }
  function evBytaSkala(r, bensin, idag) {
    const max = evBytaMax(r, bensin), eget = idag && Math.abs(idag - bensin) > 0.005, X = function (k) { return 10 + k / max * 320; };
    const kr = function (n) { return n.toFixed(1).replace('.', ',') + ' kr'; };
    const gh = X(r.gransHemma), gp = r.gransPublik ? X(r.gransPublik) : null, xb = bensin ? X(bensin) : null;
    return '<svg class="ev-byta-skala" viewBox="0 0 340 44" role="img" aria-label="Elen är billigare än bensin när bensinen kostar mer än ' + kr(r.gransHemma) + ' per liter med hemmaladdning' + (r.gransPublik ? ' och ' + kr(r.gransPublik) + ' med publik laddning' : '') + '">'
      + '<defs><clipPath id="evb-c"><rect x="10" y="14" width="320" height="16" rx="8"/></clipPath></defs>'
      + '<g clip-path="url(#evb-c)"><rect x="10" y="14" width="320" height="16" fill="#ea580c"/><rect x="' + gh.toFixed(1) + '" y="14" width="460" height="16" fill="#22c55e"/>' + (gp && gp > gh ? '<rect x="' + gp.toFixed(1) + '" y="14" width="460" height="16" fill="#0ea5e9"/>' : '') + '</g>'
      + (eget ? '<path d="M' + X(idag).toFixed(1) + ' 8V36" stroke="#fff" stroke-width="2" stroke-dasharray="3 3"/>' : '')
      + (xb ? '<g transform="translate(' + xb.toFixed(1) + ' 22)"><circle r="14" fill="#fff" stroke="#0b1426" stroke-width="3"/><path d="M-3-4l-4 4 4 4M3-4l4 4-4 4" fill="none" stroke="#0b1426" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/></g>' : '') + '</svg>';
  }

  /**
   * Vad bytet gett efter varje år: ett startbelopp (premien minus det bytet kostar) plus besparingen på drivmedlet.
   * Tio staplar. Tar det längre än tio år att nå plus visas vartannat år i stället.
   */
  function evBytaAr(spar, kostnad, premie) {
    const start = kostnad != null ? (premie || 0) - kostnad : 0, steg = start < 0 && spar > 0 && -start / spar > 10 ? 2 : 1;
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(function (i) { return { ar: i * steg, kr: Math.round(start + spar * i * steg) }; });
  }
  /** Staplarna i 3D med en elbil som kör förbi. Röda under nollan, gröna när bytet har betalat sig. */
  function evBytaResa(r, v) {
    const ar = evBytaAr(r.spar, v.kostnad, v.premie), sista = ar[9], stilla = matchMedia('(prefers-reduced-motion:reduce)').matches;
    const topp = Math.max(0, ...ar.map(function (a) { return a.kr; })), botten = Math.min(0, ...ar.map(function (a) { return a.kr; })), spann = (topp - botten) || 1;
    const noll = 48 + topp / spann * 104, plus = ar.findIndex(function (a) { return a.kr >= 0; });
    const tal = function (n) { return (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('sv-SE'); };
    const stapel = ar.map(function (a, i) {
      const x = 16 + i * 31, h = Math.max(2, Math.abs(a.kr) / spann * 104), upp = a.kr >= 0, y = upp ? noll - h : noll, f = upp ? ['#22c55e', '#86efac', '#15803d'] : ['#e11d48', '#fda4af', '#9f1239'];
      return '<g class="ev-resa-p' + (upp ? '' : ' ner') + '" style="animation-delay:' + i * 60 + 'ms"><path fill="' + f[0] + '" d="M' + x + ' ' + y.toFixed(1) + 'h17v' + h.toFixed(1) + 'h-17z"/><path fill="' + f[1] + '" d="M' + x + ' ' + y.toFixed(1) + 'l6-5h17l-6 5z"/><path fill="' + f[2] + '" d="M' + (x + 17) + ' ' + y.toFixed(1) + 'l6-5v' + h.toFixed(1) + 'l-6 5z"/></g>'
        + '<text class="l" x="' + (x + 10) + '" y="190" text-anchor="middle">' + a.ar + '</text>';
    }).join('');
    const flagga = plus > 0 ? '<g transform="translate(' + (27 + plus * 31) + ' ' + (noll - Math.max(2, ar[plus].kr / spann * 104) - 5).toFixed(1) + ')"><circle class="ev-resa-glod" r="13" fill="#fde047"/><path d="M0 0V-20" stroke="#fff" stroke-width="2"/><path d="M0-20l14 5-14 5z" fill="#fde047"/></g>' : '';
    const bil = '<g><path d="M-15 0v-6q1-3 6-4l5-5h9l6 5q5 1 5 5v5z" fill="#38bdf8"/><path d="M-6-10l3-3h8l4 3z" fill="#0b1a33"/><circle cx="-8" cy="0" r="3.500" fill="#0b1220" stroke="#e2e8f0" stroke-width="1.500"/><circle cx="9" cy="0" r="3.500" fill="#0b1220" stroke="#e2e8f0" stroke-width="1.500"/><path d="M16-5l16-3v8z" fill="#fef9c3" opacity=".35"/>'
      + (stilla ? '' : '<animateMotion dur="9s" repeatCount="indefinite" path="M-30 173H385"/>') + '</g>';
    return '<div class="ev-resa"><div class="ev-resa-tal"><b style="color:' + (sista.kr >= 0 ? '#86efac' : '#fda4af') + '">' + (sista.kr > 0 ? '+' : '') + tal(sista.kr) + ' kr</b><span>efter ' + sista.ar + ' år med laddning hemma' + (v.kostnad > 0 ? ', när bytet är betalt' : '') + (v.kostnad != null && v.premie ? (v.kostnad > 0 ? ' och' : ', med') + ' premien inräknad' : '') + '</span></div>'
      + '<svg viewBox="0 0 340 198" role="img" aria-label="Efter ' + sista.ar + ' år har bytet gett ' + tal(sista.kr) + ' kronor' + (plus > 0 ? '. Det har betalat sig efter ' + ar[plus].ar + ' år' : '') + '">'
      + '<defs><linearGradient id="evr-h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b1437"/><stop offset=".7" stop-color="#3b1d6e"/><stop offset="1" stop-color="#9d3f86"/></linearGradient></defs>'
      + '<rect width="340" height="176" rx="12" fill="url(#evr-h)"/><g class="ev-resa-stjarnor" fill="#fff">' + [[22, 16], [61, 30], [98, 12], [142, 25], [187, 10], [233, 28], [271, 14], [318, 24]].map(function (p) { return '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="1.100"/>'; }).join('') + '</g>'
      + '<rect y="162" width="340" height="14" fill="#111a30"/><path d="M0 169H340" stroke="#fde68a" stroke-width="1.500" stroke-dasharray="10 9" opacity=".55"/>'
      + '<path d="M8 ' + noll.toFixed(1) + 'H332" stroke="#fff" stroke-opacity=".55" stroke-dasharray="3 4"/>' + stapel + flagga + (stilla ? '<g transform="translate(300 173)">' + bil + '</g>' : bil) + '</svg>'
      + '<small>År efter bytet. ' + (plus > 0 ? '🚩 Här har bytet betalat sig.' : plus < 0 ? (r.spar > 0 ? 'Bytet hinner inte betala sig på drivmedlet under den här tiden.' : 'Med de här priserna är elen dyrare än bensinen.') : (v.kostnad === 0 ? 'Bytet kostar inget, så du går plus från dag ett.' : 'Stapeln växer med det du sparar på drivmedlet.')) + '</small></div>';
  }

  /** Räknar om rutan "När lönar det sig att byta". Utan vald bil gäller en vanlig elbil på 2 kWh per mil. */
  function evBytaRita() {
    const rutor = document.querySelectorAll('.ev-byta:not(.ev-plats)');
    if (!rutor.length) return;
    const v = evBytaVal(), bil = evBil(), L = elprisLaget(), ac = evPublikLaddare(bil), mil = bil ? verkligaMil(bil.rangeKm) : null, falt = document.getElementById('ev-daily-mil');
    if (!ac && L.nyckel) hamtaPublikaLaddare(L.nyckel);
    if (L.eget == null) hamtaZonsnitt(L.zon);
    const bensin = evBensinpris(), hemma = L.hemma != null ? L.hemma : HEMMA_KR_PER_KWH, milAr = falt ? parseFloat(falt.value) || 0 : 0;
    const kwhMil = mil ? bil.batteryKwh / mil : VANLIG_KWH_PER_MIL, publik = ac ? ac.kr : (state.laddpriser && state.laddpriser.avgNationalKr) || null;
    const r = evBytaRakna({ liter: v.liter, bensin: bensin, kwhMil: kwhMil, hemma: hemma, publik: publik, mil: milAr, kostnad: v.kostnad, premie: v.premie });
    const kr = function (n) { return n.toFixed(2).replace('.', ','); }, tal = function (n, d) { return n.toLocaleString('sv-SE', { maximumFractionDigits: d || 0 }); };
    const del = function (varde, under, farg) { return '<div><strong style="color:' + farg + '">' + varde + '</strong><span>' + under + '</span></div>'; };
    // Med eget elpris vet besökaren själv vad elen kostar, och då säger zonens årstider inget.
    const s = L.eget == null ? state.elSnitt[L.zon] : null;
    const arstid = function (spot) {
      const h = hemmaprisKr(spot, L.skattKr, L.elnatKr), x = evBytaRakna({ liter: v.liter, bensin: bensin, kwhMil: kwhMil, hemma: h, mil: milAr });
      return { kr: h, spar: x ? x.spar : null };
    };
    const vinter = s ? arstid(s.vinter) : null, sommar = s ? arstid(s.sommar) : null, helar = s ? arstid(s.snitt) : null;
    let ut = '<p class="ev-byta-not">Skriv hur mycket bilen du har drar, så räknas det ut.</p>', tid = '', info = '';
    if (r) {
      // Årskostnaden som tre staplar, i samma färger som mätaren: bensin, el hemma och publik el.
      const ben = r.spar != null ? Math.round(v.liter * bensin * milAr) : null, dyrast = ben == null ? 1 : Math.max(ben, ben - r.spar, r.sparPublik != null ? ben - r.sparPublik : 0) || 1;
      const rad = function (klass, namn, kostar, spar, hur) {
        return '<div class="ev-byta-rad ' + klass + '"><span>' + namn + '</span><b>' + tal(kostar) + ' kr</b><i aria-hidden="true"><u style="width:' + Math.max(2, kostar / dyrast * 100).toFixed(1) + '%"></u></i>'
          + '<small>' + hur + (spar == null ? '' : ' · <em' + (spar < 0 ? ' class="dyr"' : '') + '>' + tal(Math.abs(spar)) + ' kr ' + (spar >= 0 ? 'billigare' : 'dyrare') + '</em>') + '</small></div>';
      };
      const extra = (v.premie ? del(tal(v.premie) + ' kr', 'i elbilspremie, om du uppfyller villkoren', '#f0abfc') : '')
        + (r.ar != null ? (r.ar === 0 ? del('Direkt', v.kostnad === 0 ? 'bytet kostar inget' : 'premien täcker vad bytet kostar', '#fde047') : del(r.ar > 50 ? 'över 50 år' : tal(r.ar, 1) + ' år', 'tills bytet betalat sig på drivmedlet' + (v.premie ? ', med premien avdragen' : ''), '#fde047')) : '');
      ut = r.spar == null ? '<p class="ev-byta-not">Skriv hur långt du kör per år, så räknas besparingen ut.</p>'
        : '<p class="ev-byta-stort">' + (r.spar >= 0 ? 'Du sparar' : 'Det kostar') + ' <b' + (r.spar < 0 ? ' class="dyr"' : '') + '>' + tal(Math.abs(r.spar)) + ' kr</b> ' + (r.spar >= 0 ? 'om året' : 'mer om året') + ' med laddning hemma</p>'
          + '<div class="ev-byta-rader">' + rad('bensin', 'Bensin', ben, null, kr(bensin) + ' kr litern')
          + rad('hemma', 'El hemma', ben - r.spar, r.spar, kr(hemma) + ' kr/kWh' + (L.eget != null ? ', ditt pris' : L.hemma != null ? ' just nu' : ', ungefär'))
          + (r.sparPublik != null ? rad('publikt', 'El på publik laddare', ben - r.sparPublik, r.sparPublik, kr(publik) + ' kr/kWh' + (ac ? ', ' + esc(ac.namn) : '')) : '') + '</div>'
          + '<p class="ev-byta-liten">Drivmedel för ' + tal(milAr) + ' mil om året med ' + (bil ? esc(bil.name) : 'en vanlig elbil') + '</p>';
      tid = (r.spar != null ? '<strong class="ev-byta-del">Så växer det med åren</strong>' : '')
        + (r.spar != null && extra ? '<div class="ev-lad-rutor">' + extra + '</div>' : '')
        + (v.premie && v.kostnad == null ? '<p class="ev-byta-tips">Premien är vald men inte avdragen än. Skriv <b>vad bytet kostar dig</b>, så räknas den in. Kostar det inget skriver du 0.</p>' : '')
        + (r.spar != null ? evBytaResa(r, v) : '');
      const fakta = function (klass, ikon, rubrik, siffror, text) {
        return '<details class="' + klass + '"><summary><i aria-hidden="true">' + ikon + '</i>' + rubrik + '</summary><div>'
          + (siffror.length ? '<div class="ev-byta-siffror">' + siffror.map(function (x) { return '<span><b>' + x[0] + '</b>' + x[1] + '</span>'; }).join('') + '</div>' : '') + text + '</div></details>';
      };
      info = '<strong class="ev-byta-del">Bra att veta</strong><div class="ev-byta-fakta">'
        + (s ? fakta('bred', '🌦️', 'Elpriset varierar över året', [[kr(vinter.kr) + ' kr', 'vinterhalvåret'], [kr(sommar.kr) + ' kr', 'sommarhalvåret'], [kr(hemma) + ' kr', 'just nu']],
          '<p>Snittpris per kWh hemma i ' + L.zon + ', allt inräknat.' + (helar.spar != null ? ' Med snittet för hela året blir laddning hemma ungefär <b>' + tal(Math.abs(helar.spar)) + ' kr ' + (helar.spar >= 0 ? 'billigare' : 'dyrare') + '</b> än bensin.' : '') + '</p>') : '')
        + fakta('', '🎁', 'Elbilspremien', [['1 300 kr', 'i månaden i 36 månader'], ['+18 000 kr', 'vid inkomst under 50 %']],
          '<ul><li>För hushåll på landsbygden med inkomst under 80 % av medelinkomsten</li><li>Bilen får vara ny eller begagnad och kosta 64 800 till 450 000 kr</li><li>Ingen i hushållet får ha haft elbil eller laddhybrid det senaste året</li><li>Beloppen gäller ansökan före 1 juli 2028</li></ul>'
          + '<a href="https://www.naturvardsverket.se/elbilspremien" target="_blank" rel="noopener">Testa om du kan söka</a>')
        + fakta('', '⛽', 'Bensinen från 2028', [['+1 kr', 'per liter, drygt']].concat(r.ets ? [['+' + tal(r.ets) + ' kr', 'om året för dig, ungefär']] : []),
          '<p>Bensin och diesel får en ny utsläppsavgift i EU, ETS2. Marknaden avgör priset, så det kan bli både mer och mindre.</p><a href="' + ETS2_KALLA + '" target="_blank" rel="noopener">Läs mer hos Naturvårdsverket</a>')
        + '</div><p class="ev-byta-not ev-byta-liten">Räknat på ' + tal(milAr) + ' mil om året, ' + kr(hemma) + ' kr/kWh hemma (' + (L.eget != null ? 'ditt eget elpris' : L.hemma != null ? 'priset just nu i ' + L.zon + ' med skatt, elnät och moms' : 'ungefärligt pris') + ') och ' + tal(kwhMil, 1) + ' kWh per mil (' + (bil ? esc(bil.name) : 'en vanlig elbil, välj bil överst för att räkna på en viss') + '). Bara drivmedlet: skatt, försäkring, service och laddbox är inte med.</p>';
    }
    const idag = state.bensinpris || null, hem = r && bensin >= r.gransHemma, pub = r && r.gransPublik && bensin >= r.gransPublik;
    document.querySelectorAll('.ev-byta-bilresa').forEach(function (lank) {
      lank.href = evBilresaLank(bil, kwhMil, milAr, bensin);
      evFyll(lank, '<span class="ev-byta-mot"><span class="el">' + EV_BYTA_BIL + '<b>' + esc(bil ? bil.name : 'MG5 Long Range') + '</b><small>elbil' + (bil ? '' : ', som exempel') + '</small></span>'
        + '<i>mot</i><span class="bensin">' + EV_BYTA_BIL + '<b>Skoda Kamiq</b><small>bensin, automat, 110 hk, 2021</small></span></span>'
        + '<span class="ev-byta-ga">Se vad du sparar per år<em aria-hidden="true">→</em></span>');
    });
    rutor.forEach(function (ruta) {
      const dra = ruta.querySelector('.ev-byta-dra'), reglage = dra && dra.querySelector('input'), dom = ruta.querySelector('.ev-byta-dom'), mer = ruta.querySelector('.ev-byta-mer');
      dom.hidden = !(r && bensin);
      if ((v.kostnad != null || v.premie) && !mer.dataset.klar) { mer.open = true; mer.dataset.klar = '1'; }
      if (dra) {
        dra.hidden = !(r && bensin);
        if (r && bensin) {
          evFyll(dra.querySelector('.ev-byta-bild'), evBytaSkala(r, bensin, idag));
          evFyll(dom, pub ? 'Elen är billigast, både hemma och publikt' : hem ? 'Elen är billigast när du laddar hemma' : 'Bensinen är billigast vid det här priset');
          evFyll(dra.querySelector('.ev-byta-pris'), '<b>' + kr(bensin) + ' kr</b> litern<small>' + (idag && Math.abs(idag - bensin) > 0.005 ? 'I dag kostar den ' + kr(idag) + ' kr' : 'Från 2028 kanske ' + kr(bensin + ETS2_KR_PER_LITER) + ' kr') + '</small>');
          evFyll(dra.querySelector('.ev-byta-zoner'), '<li class="bensin">Bensin är billigast under <b>' + kr(r.gransHemma) + ' kr</b></li><li class="hemma">El hemma är billigare från <b>' + kr(r.gransHemma) + ' kr</b></li>' + (r.gransPublik ? '<li class="publikt">Även publik el är billigare från <b>' + kr(r.gransPublik) + ' kr</b></li>' : ''));
          ruta.dataset.lage = pub ? 'alltid' : hem ? 'hemma' : 'bensin';
          reglage.max = evBytaMax(r, bensin);
          reglage.value = bensin;
          reglage.setAttribute('aria-valuetext', kr(bensin) + ' kronor per liter');
          dra.querySelectorAll('[data-byta-pris]').forEach(function (k) {
            const p = evBytaProvpris(k.dataset.bytaPris);
            k.hidden = !p;
            k.setAttribute('aria-pressed', String(!!p && Math.abs(p - bensin) < 0.005));
          });
        }
      }
      ruta.querySelectorAll('[data-byta-premie]').forEach(function (k) { k.setAttribute('aria-pressed', String(+k.dataset.bytaPremie === (v.premie || 0))); });
      ruta.querySelectorAll('[data-byta]').forEach(function (i) {
        if (i === document.activeElement) return;
        const x = i.dataset.byta === 'bensin' ? bensin : v[i.dataset.byta];
        i.value = x > 0 || x === 0 && i.dataset.byta === 'kostnad' ? (i.dataset.byta === 'bensin' ? kr(x) : String(x).replace('.', ',')) : '';
      });
      const utdata = ruta.querySelector('.ev-byta-ut');
      evFyll(utdata, ut);
      const tidsruta = ruta.querySelector('.ev-byta-tid'), inforuta = ruta.querySelector('.ev-byta-info');
      evFyll(tidsruta, tid);
      // Det man har fällt ut ska förbli öppet när siffrorna räknas om.
      const oppna = Array.from(inforuta.querySelectorAll('details')).map(function (d) { return d.open; });
      evFyll(inforuta, info);
      inforuta.querySelectorAll('details').forEach(function (d, i) { if (oppna[i]) d.open = true; });
      // Rutan ritas om medan man drar: då ska staplarna inte växa om och bilen inte börja från början.
      ruta.querySelectorAll('.ev-resa svg').forEach(function (g) { if (g.setCurrentTime) g.setCurrentTime(performance.now() / 1000); });
      if (r && r.spar != null) setTimeout(function () { tidsruta.classList.add('ev-sedd'); }, 1300);
    });
  }
  /** Knapparna under mätaren. Null när dagens pris inte har hämtats än. */
  function evBytaProvpris(vilket) {
    const idag = state.bensinpris || null;
    return vilket === 'i dag' ? idag : vilket === '2028' ? (idag ? idag + ETS2_KR_PER_LITER : null) : +vilket;
  }
  /** Dagens pris sparas som tomt, så att det följer med när priset ändras. */
  function evBytaSattPris(n) {
    evBytaVal().bensin = n > 0 && !(state.bensinpris && Math.abs(n - state.bensinpris) < 0.06) ? n : null;
    try { localStorage.setItem('ev-byta', JSON.stringify(state.byta)); } catch (err) {}
    if (evBil()) window.evLaddRita(); else evBytaRita();
  }
  document.addEventListener('click', function (e) {
    const p = e.target.closest && e.target.closest('[data-byta-pris]');
    if (p) evBytaSattPris(evBytaProvpris(p.dataset.bytaPris));
  });
  document.addEventListener('input', function (e) {
    if (e.target && e.target.dataset && 'bytaDra' in e.target.dataset) evBytaSattPris(Math.max(1, parseFloat(e.target.value)));
  });
  document.addEventListener('click', function (e) {
    const k = e.target.closest && e.target.closest('[data-byta-premie]');
    if (!k) return;
    evBytaVal().premie = +k.dataset.bytaPremie;
    try { localStorage.setItem('ev-byta', JSON.stringify(state.byta)); } catch (err) {}
    evBytaRita();
  });
  document.addEventListener('input', function (e) {
    const id = e.target && e.target.dataset && e.target.dataset.byta;
    if (!id) return;
    const n = parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.'));
    evBytaVal()[id] = (n > 0 || n === 0 && id === 'kostnad') && n < 1e8 ? n : null;
    try { localStorage.setItem('ev-byta', JSON.stringify(state.byta)); } catch (err) {}
    evBytaRita();
    if (evBil()) window.evLaddRita();
  });
  fetch(BILRESA_API + '/api/fuel-price').then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) { if (d && d.bensin95 > 5 && d.bensin95 < 60) { state.bensinpris = d.bensin95; window.evLaddRita(); } }).catch(function () {});

  /**
   * Laddning där bilen ändå står parkerad (2026-12-25, på användarens begäran): hemma, på gymmet och
   * på jobbet. Den som saknar laddare hemma kan ofta täcka en stor del av körningen på det sättet.
   * Värdena är exempel som man byter mot sina egna. kr null = vanligt publikt pris.
   */
  const LADDPLATSER = [{ id: 'gym', ikon: '💪', namn: 'Gymmet', pa: 'på gymmet', ton: '#4ade80', kw: 22, tim: 2, ggr: 8 },
    { id: 'jobb', ikon: '💼', namn: 'Jobbet', pa: 'på jobbet', ton: '#38bdf8', kw: 11, tim: 8, ggr: 20 }];
  const VANLIGT_PUBLIKT_KR = 5;   // samma nivå som operatörspriserna för vanliga stolpar
  function evPlatsVal() {
    if (!state.platser) {
      let s = null;
      try { s = JSON.parse(localStorage.getItem('ev-platser') || 'null'); } catch (e) {}
      s = s && typeof s === 'object' ? s : {};
      state.platser = { hemma: s.hemma === true };
      LADDPLATSER.forEach(function (p) { state.platser[p.id] = Object.assign({ pa: false, kr: null, kw: p.kw, tim: p.tim, ggr: p.ggr }, s[p.id]); });
    }
    return state.platser;
  }

  /**
   * Vad laddningen på platserna räcker till under en månad. Bilen styr effekten (de flesta tar 11 kW
   * även på en stolpe på 22), och ett besök kan aldrig fylla mer än 80 % av batteriet. Platserna
   * täcker behovet i tur och ordning, resten laddas till restKr. Det som inte behövs kostar inget.
   *
   * @param v bil, mil (per år), restKr och platser: { id, kr, kw, tim, ggr }
   */
  function evPlatsRakna(v) {
    const milBatteri = verkligaMil(v.bil.rangeKm);
    if (!milBatteri || !(v.bil.batteryKwh > 0) || !(v.mil > 0)) return null;
    const kwhMil = v.bil.batteryKwh / milBatteri, behov = v.mil / 12 * kwhMil;
    let kvar = behov, kr = 0;
    const rader = v.platser.map(function (p) {
      const kw = Math.min(p.kw || 0, v.bil.maxAcKw || 11), gang = Math.min(kw * (p.tim || 0), v.bil.batteryKwh * 0.8);
      const anvant = Math.min(kvar, gang * (p.ggr || 0));
      kvar -= anvant;
      kr += anvant * p.kr;
      return { id: p.id, kw: kw, gangKwh: gang, gangMil: gang / kwhMil, gangKr: gang * p.kr, andel: anvant / behov * 100, begransad: p.kw > kw };
    });
    return { rader: rader, andel: (behov - kvar) / behov * 100, restKwh: kvar, behovKwh: behov, kr: kr + kvar * v.restKr, milManad: v.mil / 12 };
  }

  function buildPlatser() {
    const knapp = function (id, ikon, namn) { return '<button type="button" data-plats="' + id + '" aria-pressed="false"><i aria-hidden="true">' + ikon + '</i>' + namn + '</button>'; };
    const falt = function (p, id, etikett, enhet) {
      return '<label><span>' + etikett + '</span><span class="ev-byta-falt"><input type="text" inputmode="decimal" autocomplete="off" data-plats-falt="' + p.id + '.' + id + '"><em>' + enhet + '</em></span></label>';
    };
    return '<div class="ev-byta ev-plats" id="ev-plats" style="border-color:rgba(74,222,128,.4)"><strong class="ev-byta-rubrik"><i aria-hidden="true">🅿️</i>Kan du ladda där du ändå är?</strong>'
      + '<p class="ev-byta-not" style="margin:0">Bilen kan ladda medan du tränar, jobbar eller sover. Välj var du har en laddare.</p>'
      + '<div class="ev-plats-val" role="group" aria-label="Var har du en laddare?">' + knapp('hemma', '🏠', 'Hemma') + LADDPLATSER.map(function (p) { return knapp(p.id, p.ikon, p.namn); }).join('') + '</div>'
      + LADDPLATSER.map(function (p) {
          return '<div class="ev-plats-falt" data-plats-ruta="' + p.id + '" hidden><strong>' + p.ikon + ' Laddaren ' + p.pa + '</strong><div class="ev-byta-in">'
            + falt(p, 'kr', 'Pris', 'kr/kWh') + falt(p, 'kw', 'Laddaren klarar', 'kW') + falt(p, 'tim', 'Så länge står du', 'timmar') + falt(p, 'ggr', 'Så ofta', 'ggr/månad') + '</div><p class="ev-plats-svar"></p></div>';
        }).join('')
      + '<div class="ev-plats-ut" aria-live="polite"></div></div>';
  }

  function evPlatsRita() {
    const ruta = document.getElementById('ev-plats'), bil = evBil();
    if (!ruta || !bil) return;
    const v = evPlatsVal(), L = elprisLaget(), ac = evPublikLaddare(bil), publik = ac ? ac.kr : VANLIGT_PUBLIKT_KR;
    const hemma = L.hemma != null ? L.hemma : HEMMA_KR_PER_KWH, falt = document.getElementById('ev-daily-mil'), mil = falt ? parseFloat(falt.value) || 0 : 0;
    const tal = function (n) { return n.toLocaleString('sv-SE', { maximumFractionDigits: n < 10 ? 1 : 0 }); }, kr = function (n) { return n.toFixed(2).replace('.', ','); };
    ruta.querySelectorAll('[data-plats]').forEach(function (k) { const x = v[k.dataset.plats]; k.setAttribute('aria-pressed', String(k.dataset.plats === 'hemma' ? x : x.pa)); });
    ruta.querySelectorAll('[data-plats-falt]').forEach(function (f) {
      const d = f.dataset.platsFalt.split('.'), n = v[d[0]][d[1]];
      f.placeholder = d[1] === 'kr' ? kr(publik) : '0';
      if (f !== document.activeElement) f.value = n == null ? '' : String(n).replace('.', ',');
    });
    const platsKr = function (p) { return v[p.id].kr != null ? v[p.id].kr : publik; };
    // Billigast först: gratis laddning på jobbet ska användas före den man betalar för.
    const valda = LADDPLATSER.filter(function (p) { return v[p.id].pa; }).sort(function (a, b) { return platsKr(a) - platsKr(b); });
    const r = evPlatsRakna({ bil: bil, mil: mil, restKr: v.hemma ? hemma : publik,
      platser: valda.map(function (p) { const x = v[p.id]; return { id: p.id, kr: platsKr(p), kw: x.kw, tim: x.tim, ggr: x.ggr }; }) });
    LADDPLATSER.forEach(function (p) {
      const el = ruta.querySelector('[data-plats-ruta="' + p.id + '"]'), rad = r && r.rader.find(function (x) { return x.id === p.id; });
      el.hidden = !v[p.id].pa;
      if (rad) evFyll(el.querySelector('.ev-plats-svar'), rad.gangKwh > 0 ? 'Varje gång får du ungefär <b>' + tal(rad.gangMil) + ' mil</b> (' + tal(rad.gangKwh) + ' kWh) för <b>' + Math.round(rad.gangKr) + ' kr</b>.'
        + (rad.begransad ? ' Laddaren klarar ' + tal(v[p.id].kw) + ' kW, men bilen tar emot högst ' + tal(rad.kw) + ' kW.' : '') : 'Fyll i hur länge du står där, så räknas milen ut.');
    });
    let ut = '';
    if (!valda.length && !v.hemma) ut = '<p class="ev-byta-not">💡 Du kan välja flera. Prova Gymmet: även utan laddare hemma kan träningen räcka till en stor del av körningen.</p>';
    else if (!r) ut = '<p class="ev-byta-not">Skriv din körsträcka högst upp på sidan, så räknas månaden ut.</p>';
    else {
      const namn = valda.map(function (p) { return p.pa; }).join(' och '), pct = Math.round(r.andel), bensin = evBensinpris(), liter = evBytaVal().liter;
      const bensinKr = bensin > 0 && liter > 0 ? r.milManad * liter * bensin : null, spar = bensinKr != null ? Math.round(bensinKr - r.kr) : null;
      const del = function (varde, text, farg) { return '<div><strong style="color:' + farg + '">' + varde + '</strong><span>' + text + '</span></div>'; };
      const rest = v.hemma ? '#fbbf24' : 'transparent';
      ut = '<div class="ev-plats-matare" role="img" aria-label="' + (valda.length ? 'Laddningen ' + namn + ' täcker ' + pct + ' procent av din körning' : 'Allt laddas hemma') + '">'
        + r.rader.map(function (x) { return '<i style="width:' + x.andel.toFixed(1) + '%;background:' + LADDPLATSER.find(function (p) { return p.id === x.id; }).ton + '"></i>'; }).join('')
        + '<i style="flex:1;background:' + rest + '"></i></div>'
        + '<p class="ev-byta-svar" style="margin:6px 0 0">' + (!valda.length ? 'Allt laddas hemma medan bilen ändå står.'
          : pct >= 100 ? 'Laddningen ' + namn + ' räcker till <b>all din körning</b>.' + (v.hemma ? '' : ' Du klarar dig utan laddare hemma.')
          : 'Laddningen ' + namn + ' räcker till <b>' + pct + ' %</b> av din körning. Resten, ' + tal(r.restKwh) + ' kWh i månaden, laddar du ' + (v.hemma ? 'hemma.' : 'på en annan publik laddare.')) + '</p>'
        + (v.hemma && valda.length && hemma < platsKr(valda[0]) ? '<p class="ev-byta-not">🏠 Hemma är elen billigare, ' + kr(hemma) + ' kr/kWh. Om allt laddas där kostar det ~' + Math.round(r.behovKwh * hemma).toLocaleString('sv-SE') + ' kr i månaden.</p>' : '')
        + '<div class="ev-lad-rutor">' + del('~' + Math.round(r.kr).toLocaleString('sv-SE') + ' kr', 'el per månad', '#86efac')
        + (spar != null ? del('~' + Math.round(bensinKr).toLocaleString('sv-SE') + ' kr', 'bensin för samma körning', '#fca5a5') + del(Math.abs(spar).toLocaleString('sv-SE') + ' kr', (spar >= 0 ? 'billigare' : 'dyrare') + ' per månad med el', '#fde047') : '') + '</div>'
        + '<p class="ev-byta-not ev-byta-liten">Räknat på ' + Math.round(r.milManad) + ' mil i månaden' + (valda.length ? '. Parkeringen är inte med, för den betalar du även med en bensinbil. Kolla om platsen tar en avgift när bilen är färdigladdad' : '')
        + (v.hemma ? '. Hemma kostar elen ' + kr(hemma) + ' kr/kWh' : r.restKwh > 0.5 ? '. Annan publik laddare: ' + kr(publik) + ' kr/kWh' : '') + '. Vintertid drar bilen mer.</p>';
    }
    evFyll(ruta.querySelector('.ev-plats-ut'), ut);
  }
  function evPlatsSpara() {
    try { localStorage.setItem('ev-platser', JSON.stringify(state.platser)); } catch (e) {}
    evPlatsRita();
  }
  document.addEventListener('click', function (e) {
    const k = e.target.closest && e.target.closest('[data-plats]');
    if (!k) return;
    const v = evPlatsVal(), id = k.dataset.plats;
    if (id === 'hemma') v.hemma = !v.hemma; else v[id].pa = !v[id].pa;
    evPlatsSpara();
  });
  document.addEventListener('input', function (e) {
    const d = e.target && e.target.dataset && e.target.dataset.platsFalt;
    if (!d) return;
    const n = parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.')), id = d.split('.'), tak = { kr: 50, kw: 50, tim: 24, ggr: 31 }[id[1]];
    evPlatsVal()[id[0]][id[1]] = n >= 0 ? Math.min(n, tak) : id[1] === 'kr' ? null : 0;
    evPlatsSpara();
  });

  /**
   * Laddsidan för den valda bilen (2026-12-20, på användarens begäran): elnätet, laddstolpen och
   * batteriet med bilens egna värden, laddtidskalkylatorn, kostnaden i användarens elzon och tips
   * för bilen. Förut låg kalkylatorn och elpriset i en egen avdelning.
   *
   * Här byggs stommen. Siffrorna fylls i av evLaddRita, så att reglagen och strömmens animation
   * inte byggs om varje gång ett värde ändras.
   */
  function buildLaddning(bil) {
    const namn = esc(bil.name), marke = markeAv(bil.name), linje = linjeAv(modellAv(bil.name, marke));
    const fran = state.laddFran != null ? state.laddFran : 20, till = state.laddTill != null ? state.laddTill : 80;
    const reglage = function (id, etikett, min, max, varde) {
      return '<label><div class="ev-calc-etikett">' + etikett + ' <b id="ev-calc-' + id + '-val">' + varde + '</b> %</div>'
        + '<input type="range" class="ev-calc-slider" id="ev-calc-' + id + '" min="' + min + '" max="' + max + '" value="' + varde + '" oninput="evCalcUpdate()"></label>';
    };
    return '<div class="ev-lad" id="ev-calc-card" data-verktyg="Min laddning" hidden>'
      + '<div class="ev-lad-huvud"><strong>Laddning för ' + namn + '</strong><span>Batteri ' + bil.batteryKwh.toLocaleString('sv-SE') + ' kWh'
      + (bil.maxDcKw > 0 ? ' · snabbladdar upp till ' + bil.maxDcKw.toLocaleString('sv-SE') + ' kW' : ' · kan inte snabbladda') + '</span></div>'
      + '<div class="ev-lad-scen"><svg class="ev-lad-bild" viewBox="0 0 420 214" role="img" aria-label="Ström från elnätet går genom en laddstolpe och en kabel in i bilens batteri">'
      + '<defs><linearGradient id="evlk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bae6fd"/><stop offset=".35" stop-color="#38bdf8"/><stop offset="1" stop-color="#075985"/></linearGradient>'
      + '<linearGradient id="evlg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bbf7d0"/><stop offset=".3" stop-color="#22c55e"/><stop offset="1" stop-color="#14532d"/></linearGradient>'
      + '<linearGradient id="evlb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#23355c"/><stop offset="1" stop-color="#0a1226"/></linearGradient></defs>'
      + '<ellipse cx="212" cy="206" rx="186" ry="7" fill="#000" opacity=".45"/>'
      // Elnätet (2026-12-22): strömmen går från kraftledningen till laddstolpen och genom kabeln in i
      // batteriet. Ersätter kranen, som finns kvar i den allmänna guiden om kW och kWh.
      + '<g fill="none" stroke="#7da2d6" stroke-width="1.6" opacity=".6"><path d="M136 106l11-64h6l11 64M128 50h44M133 62h34M143 72l15 16M157 72l-17 16"/></g>'
      + '<g fill="none" stroke="#bfdbfe" stroke-width="2.6" stroke-linejoin="round"><path d="M24 106L45 8h10l21 98M12 24h76M6 44h88M12 24l33-10M88 24L55 14M6 44l36-12M94 44L58 32M38 44l26 24M62 44L33 68M33 68l38 22M67 68L28 90"/></g>'
      + '<g fill="none" stroke="#60a5fa" stroke-width="1.5" opacity=".75"><path d="M12 26q60 34 119 26M88 26q24 24 81 26M172 52q28 14 62 -10"/></g>'
      + '<path class="ev-lad-strom" d="M88 26q24 24 81 26M172 52q28 14 62 -10" fill="none" stroke="#fde047"/>'
      + '<path d="M286 22l12-9v84l-12 9z" fill="#0b1730"/><path d="M234 22l12-9h52l-12 9z" fill="#93c5fd"/><rect x="234" y="22" width="52" height="84" rx="5" fill="url(#evlk)"/>'
      + '<rect x="240" y="29" width="40" height="32" rx="4" fill="#04121f" stroke="#7dd3fc" stroke-width="1.2"/>'
      + '<text id="ev-lad-skarm" x="260" y="46" text-anchor="middle" font-size="15" font-weight="800" fill="#fde047"></text><text x="260" y="56" text-anchor="middle" font-size="8.5" font-weight="700" fill="#e0f2fe">kW</text>'
      + '<path d="M263 67l-11 17h8l-3 14 12-18h-8z" fill="#fde047"/>'
      + '<path d="M34 104h348l-16 16H18z" fill="#4ade80" opacity=".32"/><path d="M382 104v76l-16 16v-76z" fill="#166534" opacity=".7"/>'
      + '<path d="M366 142h20l10-9v38l-10 9h-20z" fill="#86efac"/>'
      + '<path id="ev-lad-kabel" d="M298 58c34-34 112-30 112 34 0 34 8 60-12 60" fill="none" stroke="#0b1220" stroke-width="13" stroke-linecap="round"/>'
      + '<path class="ev-lad-strale" d="M298 58c34-34 112-30 112 34 0 34 8 60-12 60" fill="none" stroke="#fde047"/>'
      + '<rect x="292" y="50" width="11" height="16" rx="3" fill="#e2e8f0"/>'
      + '<rect x="18" y="120" width="348" height="76" rx="10" fill="url(#evlb)" stroke="#86efac" stroke-width="4"/>'
      + '<rect id="ev-lad-fore" x="26" y="128" height="60" rx="5" fill="#15803d"/><rect id="ev-lad-fyll" y="128" height="60" rx="5" fill="url(#evlg)"/>'
      + '<path d="M291.6 124v68" stroke="#fff" stroke-width="1.5" stroke-dasharray="4 4" opacity=".5"/>'
      + '<text id="ev-lad-pct" x="192" y="166" text-anchor="middle" font-size="24" font-weight="800" fill="#fff" stroke="#052e16" stroke-width="4" paint-order="stroke"></text></svg>'
      + '<div class="ev-lad-fakta"><div style="--ton:#7dd3fc"><strong id="ev-lad-kw"></strong><b>Så snabbt laddar den</b><small id="ev-lad-kw-text"></small></div>'
      + '<div style="--ton:#86efac"><strong id="ev-lad-kwh"></strong><b>Så mycket fyller du på</b><small id="ev-lad-kwh-text"></small></div></div></div>'
      + '<div class="ev-calc-reglage">' + reglage('from', 'Ladda från', 0, 90, fran) + reglage('to', 'Till', 10, 100, till) + '</div>'
      + '<div class="ev-lad-fraga">Var laddar du?</div><div id="ev-lad-satt" class="ev-lad-satt" role="group" aria-label="Var laddar du?"></div>'
      + '<div id="ev-calc-result" class="ev-calc-svar"></div>'
      + buildPlatser()
      + '<div class="ev-lad-mellan">Tips för ' + esc(linje) + '</div><div id="ev-lad-tips" class="ev-lad-tips"></div>'
      + buildByta()
      + evMerOm('Laddning', 'laddning')
      + '</div>';
  }

  /** Knappen från den egna bilens sida till det allmänna om samma sak. */
  function evMerOm(amne, text) {
    return '<button type="button" class="ev-mer-om" data-hubb="' + esc(amne) + '">🌍 Allmänt om ' + text + ': tips, nyheter och videor</button>';
  }

  /**
   * "Min elbil" (2026-12-20): solen i den egna bilens system. Fyra kort med bilens viktigaste tal,
   * ett per planet, och det som skrivits om just den bilen. Talen fylls i av evMinRita.
   */
  function buildMinElbil(bil, bilFakta, facts, press) {
    const marke = markeAv(bil.name), linje = linjeAv(modellAv(bil.name, marke));
    // Tips och nyheter som nämner bilen. Ett namn utan både bokstav och siffra, som Zoe eller 208,
    // är för vanligt i löptext och kräver att märket också nämns.
    const ord = new RegExp('(^|[^\\p{L}\\d])' + linje.replace(/[^\p{L}\d\s]/gu, '\\$&') + '($|[^\\p{L}\\d])', 'iu');
    const tydligt = /\d/.test(linje) && /\p{L}/u.test(linje);
    const omBilen = function (text) {
      const r = text.replace(/<[^>]*>/g, '');
      return ord.test(r) && (tydligt || r.toLowerCase().includes(marke.toLowerCase()));
    };
    const om = (bilFakta ? [{ icon: '🤖', text: bilFakta }] : []).concat(facts.filter(function (f) { return omBilen(f.text); }).slice(0, 3));
    const nytt = press.filter(function (n) { return omBilen(n.rubrik); }).map(function (n) { return { lank: n.lank, rubrik: n.rubrik, kalla: n.kalla }; })
      .concat(evVideor().filter(function (v) { return omBilen(v.titel); }).map(function (v) {
        return { lank: 'https://www.youtube.com/watch?v=' + v.id, rubrik: v.titel, kalla: v.kanal };
      })).slice(0, 4);
    const kort = function (kanal, ikon, ton, rubrik, id) {
      return '<button type="button" data-hubb="' + kanal + '" style="--ton:' + ton + '"><span><i aria-hidden="true">' + ikon + '</i>' + rubrik + '</span><strong id="ev-min-' + id + '">–</strong><small id="ev-min-' + id + '-text"></small></button>';
    };
    return '<div class="ev-lad" data-verktyg="Min elbil" hidden>'
      + '<div class="ev-lad-huvud"><strong>Så blir livet med ' + esc(bil.name) + '</strong><span>Allt här är räknat på bilen du valt, din körsträcka och din elzon. Välj vad du vill göra.</span></div>'
      + '<div class="ev-min-kort">' + kort('Min laddning', '⚡', '#22c55e', 'Laddning', 'laddning') + kort('Min räckvidd', '🔋', '#38bdf8', 'Räckvidd & batteri', 'rackvidd')
      + kort('Elpriset', '💡', '#facc15', 'Elpriset', 'elpris') + kort('Planera rutt', '🗺️', '#60a5fa', 'Planera rutt', 'rutt') + kort('Resekostnad', '⚖️', '#fb923c', 'Resa & årskostnad', 'resa') + '</div>'
      + (om.length || nytt.length ? '<div class="ev-lad-mellan">Skrivet om ' + esc(linje) + '</div><div class="ev-lad-om">'
        + om.map(function (f) { return '<div><i aria-hidden="true">' + f.icon + '</i><span>' + f.text + '</span></div>'; }).join('')
        + nytt.map(function (n) {
            return '<a href="' + esc(n.lank) + '" target="_blank" rel="noopener"><i aria-hidden="true">📰</i><span>' + esc(n.rubrik) + ' <small>' + esc(n.kalla || '') + '</small></span></a>';
          }).join('') + '</div>' : '')
      + '</div>';
  }

  /** Räckvidden och batteriet för den valda bilen. Reglaget och vädret ritas av evMinRita. */
  function buildRackvidd(bil) {
    const skala = Math.max(10, Math.ceil(verkligaMil(bil.rangeKm) / 10) * 10), x = function (mil) { return 20 + 372 * mil / skala; };
    const steg = skala > 50 ? 20 : 10;
    let streck = '';
    for (let m = 0; m <= skala; m += steg) streck += '<path d="M' + x(m) + ' 112v9" stroke="#93c5fd" stroke-width="2"/><text x="' + x(m) + '" y="137" text-anchor="middle" font-size="12" fill="#cfe0ff">' + m + '</text>';
    const pct = state.batteriNu != null ? state.batteriNu : 80;
    return '<div class="ev-lad" id="ev-rv" data-verktyg="Min räckvidd" data-skala="' + skala + '" hidden>'
      + '<div class="ev-lad-huvud"><strong>Räckvidd och batteri för ' + esc(bil.name) + '</strong><span>Batteri ' + bil.batteryKwh.toLocaleString('sv-SE') + ' kWh'
      + (bil.rangeKm ? ' · ' + Math.round(bil.rangeKm / 10) + ' mil enligt WLTP, ungefär ' + verkligaMil(bil.rangeKm) + ' mil i verkligheten' : '') + '</span></div>'
      + '<div class="ev-lad-scen ev-rv-scen"><svg class="ev-lad-bild" viewBox="0 0 420 144" role="img" aria-label="En väg som visar hur långt bilen kommer">'
      + '<defs><linearGradient id="evrv" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0369a1"/><stop offset="1" stop-color="#7dd3fc"/></linearGradient></defs>'
      + '<path d="M28 74h380l-16 22H12z" fill="#24324f"/><path d="M12 96h380v12H12z" fill="#0d1730"/><path d="M392 96l16-22v12l-16 22z" fill="#0a1226"/>'
      + '<path id="ev-rv-fyll" fill="url(#evrv)"/><path d="M20 85h380" stroke="#fff" stroke-width="2" stroke-dasharray="14 12" opacity=".75"/>'
      + '<g id="ev-rv-bil"><text x="0" y="82" text-anchor="middle" font-size="42" transform="scale(-1 1)">🚗</text><rect x="-34" y="4" width="68" height="28" rx="14" fill="#0b1c38" stroke="#7dd3fc" stroke-width="2"/>'
      + '<text id="ev-rv-mil" x="0" y="23" text-anchor="middle" font-size="15" font-weight="800" fill="#fff"></text></g>' + streck + '</svg></div>'
      + '<div class="ev-calc-reglage"><label><div class="ev-calc-etikett">Så mycket är batteriet laddat <b id="ev-rv-pct">' + pct + '</b> %</div>'
      + '<input type="range" class="ev-calc-slider" id="ev-rv-batteri" min="5" max="100" step="5" value="' + pct + '" oninput="evMinRita()"></label></div>'
      + '<div class="ev-rv-vader" role="group" aria-label="Väder">' + [['sommar', '☀️', 'Sommar'], ['kallt', '❄️', 'Kallt'], ['smallkallt', '🥶', 'Smällkallt']].map(function (v) {
          return '<button type="button" data-vader="' + v[0] + '" onclick="evValjVader(\'' + v[0] + '\')"><i aria-hidden="true">' + v[1] + '</i> ' + v[2] + '</button>';
        }).join('') + '</div>'
      + '<div id="ev-rv-svar" class="ev-calc-svar"></div>'
      + '<div class="ev-lad-mellan">Batteriet i vardagen</div><div id="ev-rv-tips" class="ev-lad-tips"></div>'
      + evMerOm('Räckvidd & batteri', 'räckvidd och batteri') + '</div>';
  }

  /**
   * Räckvidden i siffror. Vintern är samma 20 till 40 % som i tipsen, och dagarna mellan
   * laddningarna räknas som märket vid bilvalet: från 80 ner till 20 % av batteriet.
   *
   * @param bilar alla bilar i listan, för jämförelsen
   */
  function evRackvidd(bil, bilar, pct, vader, milPerAr) {
    const full = verkligaMil(bil.rangeKm), kvar = { sommar: 1, kallt: 0.8, smallkallt: 0.6 }[vader];
    if (!full) return null;
    const alla = bilar.map(function (c) { return verkligaMil(c.rangeKm); }).filter(function (m) { return m > 0; });
    const vardag = bil.rangeKm / 10 * 0.85 * 0.6 * kvar, forbrukning = bil.batteryKwh / full;
    return { full: full, mil: Math.round(bil.rangeKm / 10 * 0.85 * kvar * pct / 100), vardag: Math.round(vardag), kwhPerMil: forbrukning / kvar,
      dagar: milPerAr > 0 ? vardag / (milPerAr / 365) : null, kwhPerAr: milPerAr > 0 ? Math.round(milPerAr * forbrukning) : null,
      slar: Math.round(alla.filter(function (m) { return m < full; }).length / alla.length * 100), antal: alla.length,
      snitt: Math.round(alla.reduce(function (a, m) { return a + m; }, 0) / alla.length), langst: Math.max.apply(null, alla) };
  }

  window.evValjVader = function evValjVader(v) { state.vader = v; window.evMinRita(); };

  /** Fyller översikten, räckvidden och planeternas texter för den valda bilen. */
  window.evMinRita = function evMinRita() {
    const bil = evBil(), $ = function (id) { return document.getElementById(id); }, rv = $('ev-rv');
    if (!bil || !rv) return;
    const tal = function (n) { return n.toLocaleString('sv-SE', { maximumFractionDigits: 1 }); };
    const milFalt = $('ev-daily-mil'), milPerAr = milFalt ? parseFloat(milFalt.value) : 0;
    const L = elprisLaget(), snabb = bil.maxDcKw > 0, ac = Math.min(11, bil.maxAcKw || 11);
    const tid = evTid(snabb ? dcLaddtidMin(bil.batteryKwh, 10, 80, bil.maxDcKw, null).min : Math.round(bil.batteryKwh * 0.7 / ac * 60));
    const pct = state.batteriNu = +$('ev-rv-batteri').value, vader = state.vader || 'sommar', r = evRackvidd(bil, state.cars, pct, vader, milPerAr);
    $('ev-min-laddning').textContent = tid;
    $('ev-min-laddning-text').textContent = '10 till 80 % ' + (snabb ? 'på en snabbladdare' : 'på laddbox');
    $('ev-min-rackvidd').textContent = r ? '~' + r.full + ' mil' : tal(bil.batteryKwh) + ' kWh';
    $('ev-min-rackvidd-text').textContent = r ? 'i verkligheten, med fullt batteri' : 'batteri';
    $('ev-min-elpris').textContent = L.hemma != null ? L.hemma.toFixed(2).replace('.', ',') + ' kr' : '…';
    $('ev-min-elpris-text').textContent = L.eget != null ? 'per kWh, ditt eget elpris' : 'per kWh hemma i ' + L.zon + ' just nu';
    $('ev-min-rutt').textContent = 'Vart ska du?';
    $('ev-min-rutt-text').textContent = 'Laddstopp för bilen, och laddare nära dig';
    $('ev-min-resa').textContent = 'El mot bensin';
    $('ev-min-resa-text').textContent = 'Vad en resa eller ett år kostar';
    $('ev-nod-laddning').textContent = '~' + tid;
    if (!r) return;
    $('ev-nod-rackvidd').textContent = '~' + r.full + ' mil';

    const slut = 20 + 372 * Math.min(1, r.mil / rv.dataset.skala);
    $('ev-rv-pct').textContent = pct;
    $('ev-rv-mil').textContent = '~' + r.mil + ' mil';
    $('ev-rv-fyll').setAttribute('d', 'M28 74H' + (slut + 8) + 'l-16 22H12z');
    $('ev-rv-bil').setAttribute('transform', 'translate(' + Math.min(384, Math.max(36, slut)) + ' 0)');
    rv.querySelectorAll('[data-vader]').forEach(function (k) { k.setAttribute('aria-pressed', String(k.dataset.vader === vader)); });
    const ruta = function (varde, text, farg) { return '<div><strong style="color:' + farg + '">' + varde + '</strong><span>' + text + '</span></div>'; };
    const ofta = !r.dagar ? null : r.dagar < 1.5 ? 'varje dag' : r.dagar < 2.5 ? 'varannan dag' : 'var ' + Math.round(r.dagar) + ':e dag';
    $('ev-rv-svar').innerHTML = '<div class="ev-lad-rutor">' + ruta('~' + r.mil + ' mil', 'kommer du på ' + pct + ' % batteri', '#7dd3fc')
      + ruta(tal(r.kwhPerMil) + ' kWh', 'går åt per mil', '#86efac') + (ofta ? ruta(ofta, 'behöver du ladda', '#f9a8d4') : '') + '</div>';
    const kort = [
      { scen: 'vardag', ikon: '🔋', ton: '#22c55e', rubrik: 'Från 80 ner till 20 %', text: 'Många laddar till 80 % och sätter i sladden igen vid 20 %. ' + (r.dagar ? 'För dig räcker det ' + (r.dagar < 1.5 ? 'ungefär en dag.' : 'ungefär ' + Math.round(r.dagar) + ' dagar.') : ''),
        stapel: ['mil', [['80 till 20 %', r.vardag], ['Hela batteriet', Math.round(r.full * { sommar: 1, kallt: 0.8, smallkallt: 0.6 }[vader])]]] },
      { scen: 'jamfor', ikon: '🏁', ton: '#a78bfa', rubrik: 'Jämfört med andra elbilar', text: 'Bilen går längre än ' + r.slar + ' % av de ' + r.antal + ' elbilarna i appen.',
        stapel: ['mil', [['Vald bil', r.full], ['Snittet', r.snitt], ['Den som går längst', r.langst]]] }
    ].concat(evBilTips(bil, {}, 0).filter(function (t) { return t.omrade === 'rackvidd'; }));
    if (r.kwhPerAr) kort.push({ scen: 'ar', ikon: '🔌', ton: '#fbbf24', rubrik: 'El på ett år', text: 'Så mycket går åt på ' + milPerAr.toLocaleString('sv-SE') + ' mil.' + (L.hemma != null ? ' Laddar du allt hemma till dagens pris blir det ungefär ' + (Math.round(r.kwhPerAr * L.hemma / 100) * 100).toLocaleString('sv-SE') + ' kr.' : ''),
      stapel: ['kWh', [['På ett år', r.kwhPerAr], ['På en månad', Math.round(r.kwhPerAr / 12)]]] });
    evFyll($('ev-rv-tips'), evTipsrutor(kort));
  };

  /** Korten om den egna bilen: tjocka plattor med pelare i 3D. Samma data som evStaplar. */
  function evTipsrutor(tips) {
    return tips.map(function (t) {
      return '<div class="ev-k3" style="--ton:' + t.ton + '"><strong><i aria-hidden="true">' + t.ikon + '</i>' + t.rubrik + '</strong><span>' + t.text + '</span>' + (t.scen ? evTipsScen(t) : evPelare(t.stapel[1], t.stapel[0])) + '</div>';
    }).join('');
  }

  /**
   * Bilden överst i varje blad i Jämför bilarna (2026-12-25, i stället för pelare på alla sex):
   *  - fall: linjer från nypriset till i dag   - blixtar: en blixt per kWh
   *  - punkter: pris mot räckvidd, alla bilar  - matare: effektmätare
   *  - vag: vägen norrut från Malmö            - glapp: verklig räckvidd mot WLTP
   * Siffran i varje märke är bilens plats i listan, så att ingen behöver skilja dem åt på färgen.
   *
   * @param platser index i data för bilarna som lyfts fram
   * @param min     index för den valda bilen, eller -1
   * @returns {{h: number, svg: string, text: string}} höjden i en 360 bred viewBox, bilden och bildtexten
   */
  function evJamforBild(bild, data, platser, min) {
    const f = function (n) { return (+n).toFixed(1); };
    const text = function (x, y, s, ankare) { return '<text x="' + f(x) + '" y="' + f(y) + '" text-anchor="' + (ankare || 'middle') + '">' + s + '</text>'; };
    const linje = function (x1, y1, x2, y2, klass) { return '<path class="' + klass + '" d="M' + f(x1) + ' ' + f(y1) + 'L' + f(x2) + ' ' + f(y2) + '"/>'; };
    const farg = function (i) { return i === min ? '#fbbf24' : '#60a5fa'; };
    const marke = function (x, y, i) {
      return '<g class="ev-jb-m' + (i === min ? ' ev-jb-din' : '') + '" data-till="' + (i + 1) + '" style="--i:' + platser.indexOf(i) + '"><title>' + esc(data[i].name) + '</title><g><circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + (i > 98 ? 12.5 : 10.5) + '"/>' + text(x, y + 4, i + 1) + '</g></g>';
    };
    // Märken som skulle täcka varandra hamnar i var sitt lager utåt.
    const lager = function (lagen, avstand) {
      const ut = [];
      lagen.forEach(function (x, n) {
        let l = 0;
        while (ut.some(function (u, m) { return u === l && Math.abs(lagen[m] - x) < avstand; })) l++;
        ut[n] = l;
      });
      return ut;
    };
    const storst = function (falt) { return Math.max.apply(null, data.map(function (c) { return c[falt]; })); };
    const jamnt = function (v) { return Math.max(1, Math.ceil(v / 200)) * 200; };
    const bilder = {
      fall: function () {
        const x1 = 64, x2 = 262, Y = function (p) { return 162 - p * 1.34; };
        // Sprid märkena i höjd, uppifrån och ner, och skjut tillbaka det som hamnat under bilden.
        const m = platser.map(function (i) { return { i: i, y: Y(data[i].val) }; }).sort(function (a, b) { return a.y - b.y; });
        m.forEach(function (p, n) { if (n) p.y = Math.max(p.y, m[n - 1].y + 24); });
        for (let n = m.length - 1, tak = 164; n >= 0; n--, tak -= 24) m[n].y = Math.min(m[n].y, tak);
        return { h: 178, text: 'Varje linje är en modell, från nypriset till i dag. Ju brantare linjen faller, desto mer värde har försvunnit.',
          svg: [100, 50, 0].map(function (p) { return linje(x1, Y(p), x2, Y(p), 'ev-jb-axel') + text(x1 - 8, Y(p) + 4, p + ' %', 'end'); }).join('')
            + text(x1, 14, 'Ny') + text(x2, 14, 'I dag')
            + data.map(function (c, i) { return platser.includes(i) ? '' : '<path class="ev-jb-alla-l" d="M' + x1 + ' ' + Y(100) + 'L' + x2 + ' ' + f(Y(c.val)) + '"><title>' + esc(c.name) + ', ' + c.val + ' %</title></path>'; }).join('')
            + m.map(function (p) {
              const v = data[p.i].val;
              return '<path d="M' + x1 + ' ' + Y(100) + 'L' + x2 + ' ' + f(Y(v)) + '" stroke="' + farg(p.i) + '" stroke-width="2.2" stroke-linecap="round"/><circle cx="' + x2 + '" cy="' + f(Y(v)) + '" r="4" fill="' + farg(p.i) + '"/>'
                + linje(x2 + 4, Y(v), 288, p.y, 'ev-jb-led') + marke(298, p.y, p.i) + text(314, p.y + 4, v + ' %', 'start');
            }).join('') };
      },
      blixtar: function () {
        const steg = Math.min(17, 316 / Math.ceil(storst('val'))), blixt = 'M8 0L1 11h5l-2 9L13 8H7.500L10 0z';
        return { h: platser.length * 32 + 4, text: 'En blixt är 1 kWh. Så många går det åt på 100 km, och ju färre desto bättre.',
          svg: platser.map(function (i, n) {
            const y = n * 32 + 18, v = data[i].val, hela = Math.ceil(v);
            const rad = function (fyll) { return Array.from({ length: hela }, function (_, k) { return '<path transform="translate(' + f(34 + k * steg) + ' ' + (y - 10) + ')" d="' + blixt + '" fill="' + fyll + '"/>'; }).join(''); };
            // Den sista blixten fylls bara till sin decimal.
            const slut = 34 + Math.floor(v) * steg + 1 + (v % 1) * 12;
            return marke(14, y, i) + rad('#1e2c4d') + '<clipPath id="ev-jb-k' + n + '"><rect x="30" y="' + (y - 12) + '" width="' + f(slut - 30) + '" height="24"/></clipPath><g clip-path="url(#ev-jb-k' + n + ')">' + rad(i === min ? '#fbbf24' : i > 2 ? '#8ea3c7' : '#60a5fa') + '</g>';
          }).join('') };
      },
      punkter: function () {
        // De dyraste bilarna hade tryckt ihop alla andra mot kanten.
        const tak = Math.max(1000000, min >= 0 ? Math.ceil(data[min].price / 250000) * 250000 : 0), kmTak = jamnt(storst('km'));
        const X = function (kr) { return 40 + kr / tak * 310; }, Y = function (km) { return 180 - km / kmTak * 158; };
        const utanfor = data.filter(function (c) { return c.price > tak; }).length;
        const m = platser.map(function (i) { const x = X(data[i].price), y = Y(data[i].km); return { i: i, x0: x, y0: y, x: x - 12, y: y - 14 }; });
        for (let varv = 0; varv < 60; varv++) m.forEach(function (a, n) {
          m.slice(n + 1).forEach(function (b) {
            const dx = b.x - a.x, dy = b.y - a.y || 0.1, d = Math.hypot(dx, dy);
            if (d >= 25) return;
            const k = (25 - d) / 2 / d;
            a.x -= dx * k; a.y -= dy * k; b.x += dx * k; b.y += dy * k;
          });
          a.x = Math.max(52, Math.min(346, a.x)); a.y = Math.max(14, Math.min(168, a.y));
        });
        return { h: 214, text: 'Varje prick är en bil. Högst upp till vänster får du mest räckvidd för pengarna.' + (utanfor ? ' ' + utanfor + ' dyrare bilar ligger utanför bilden.' : ''),
          svg: [0, 1, 2, 3, 4].map(function (n) { const km = kmTak / 4 * n; return linje(40, Y(km), 350, Y(km), 'ev-jb-axel') + text(34, Y(km) + 4, Math.round(km), 'end') + text(X(tak / 4 * n), 196, Math.round(tak / 4000 * n).toLocaleString('sv-SE')); }).join('')
            + text(34, 10, 'km', 'end') + text(195, 211, 'begagnatpris, tkr')
            + data.map(function (c, i) { return c.price > tak || platser.includes(i) ? '' : '<circle class="ev-jb-alla" data-till="' + (i + 1) + '" cx="' + f(X(c.price)) + '" cy="' + f(Y(c.km)) + '" r="3"><title>' + (i + 1) + '. ' + esc(c.name) + ': ' + c.km + ' km, ' + Math.round(c.price / 1000) + ' tkr</title></circle>'; }).join('')
            + m.map(function (p) { return linje(p.x0, p.y0, p.x, p.y, 'ev-jb-led') + '<circle cx="' + f(p.x0) + '" cy="' + f(p.y0) + '" r="4.5" fill="' + farg(p.i) + '" stroke="#0a1222" stroke-width="1.5"/>'; }).join('')
            + m.map(function (p) { return marke(p.x, p.y, p.i); }).join('') };
      },
      matare: function () {
        const tak = jamnt(storst('val')), cx = 180, cy = 160, R = 96;
        const P = function (v, r) { const a = Math.PI * (1 - v / tak); return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; };
        const stral = function (v, r1, r2, klass) { const a = P(v, r1), b = P(v, r2); return linje(a[0], a[1], b[0], b[1], klass); };
        const bage = function (v) { const s = P(v, R); return 'M' + (cx - R) + ' ' + cy + 'A' + R + ' ' + R + ' 0 0 1 ' + f(s[0]) + ' ' + f(s[1]); };
        const lag = lager(platser.map(function (i) { return data[i].val / tak * Math.PI * (R + 22); }), 25);
        const visad = min >= 0 ? min : 0, spets = P(data[visad].val, R - 34);
        return { h: 180, text: 'Effektmätaren visar hur snabbt bilen kan ladda, i kW. Visaren står på ' + (min >= 0 ? 'din bil' : 'den snabbaste') + ', och de tunna strecken är alla andra bilar.',
          svg: '<path d="' + bage(tak) + '" fill="none" stroke="#1e2c4d" stroke-width="9"/><path d="' + bage(data[visad].val) + '" fill="none" stroke="' + farg(visad) + '" stroke-width="9"/>'
            + Array.from(new Set(data.map(function (c) { return c.val; }))).map(function (v) { return stral(v, R - 14, R - 7, 'ev-jb-alla-l'); }).join('')
            + [0, 0.25, 0.5, 0.75, 1].map(function (d) { const p = P(tak * d, R - 26); return d % 1 ? text(p[0], p[1] + 4, Math.round(tak * d)) : text(d ? cx + R + 5 : cx - R, cy + 17, Math.round(tak * d), d ? 'end' : 'middle'); }).join('')
            + '<path d="M' + cx + ' ' + cy + 'L' + f(spets[0]) + ' ' + f(spets[1]) + '" stroke="' + farg(visad) + '" stroke-width="3.5" stroke-linecap="round"/><circle cx="' + cx + '" cy="' + cy + '" r="7" fill="#e2e8f0"/>' + text(cx, cy + 19, 'kW')
            + platser.map(function (i, n) { return stral(data[i].val, R - 5, R + 22 + lag[n] * 24, 'ev-jb-led'); }).join('')
            + platser.map(function (i, n) { const p = P(data[i].val, R + 22 + lag[n] * 24); return marke(p[0], p[1], i); }).join('') };
      },
      vag: function () {
        const tak = jamnt(storst('val')), X = function (km) { return 24 + km / tak * 312; };
        // Ungefärliga vägavstånd från Malmö längs E4.
        const orter = [['Malmö', 0], ['Jönköping', 290], ['Stockholm', 610], ['Gävle', 785]].filter(function (o) { return o[1] <= tak; });
        const lag = lager(platser.map(function (i) { return X(data[i].val); }), 25), hojd = 22 + Math.max.apply(null, lag) * 24, y = hojd + 44;
        // Bilarna ritas bara där de får plats utan att köra in i varandra.
        const bilar = min > 0 && X(data[0].val) - X(data[min].val) > 42 ? [0, min] : [min >= 0 ? min : 0];
        return { h: y + 42, text: 'Så långt norrut från Malmö kommer bilarna på en laddning, enligt WLTP. Avstånden är ungefärliga.',
          svg: '<rect x="14" y="' + y + '" width="332" height="13" rx="6.5" fill="#24324f"/><path d="M22 ' + (y + 6.5) + 'H340" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="9 8" opacity=".7"/>'
            + orter.map(function (o) { return linje(X(o[1]), y + 13, X(o[1]), y + 20, 'ev-jb-led') + (o[1] ? text(X(o[1]), y + 32, o[0]) : text(14, y + 32, o[0], 'start')); }).join('')
            + platser.map(function (i, n) { return linje(X(data[i].val), y + 6, X(data[i].val), y - 32 - lag[n] * 24, 'ev-jb-led') + '<circle cx="' + f(X(data[i].val)) + '" cy="' + (y + 6.5) + '" r="4" fill="' + farg(i) + '"/>'; }).join('')
            + bilar.map(function (i) { return '<g transform="translate(' + f(X(data[i].val) - 38) + ' ' + (y - 14) + ')">' + evBilSvg(farg(i)) + '</g>'; }).join('')
            + platser.map(function (i, n) { return marke(X(data[i].val), y - 32 - lag[n] * 24, i); }).join('') };
      },
      glapp: function () {
        const tak = jamnt(storst('wltp')), X = function (km) { return 40 + km / tak * 306; }, h = 26 + platser.length * 28;
        return { h: h + 18, text: 'Den fyllda punkten är verklig räckvidd och ringen är WLTP. Strecket mellan dem är kilometrarna du tappar.',
          svg: [0, 0.25, 0.5, 0.75, 1].map(function (d) { return linje(X(tak * d), 18, X(tak * d), h, 'ev-jb-axel') + text(X(tak * d), h + 14, Math.round(tak * d) + (d === 1 ? ' km' : ''), d === 1 ? 'end' : 'middle'); }).join('')
            + text(X(data[0].real), 12, 'verklig', 'end') + text(X(data[0].wltp), 12, 'WLTP')
            + platser.map(function (i, n) {
              const y = 36 + n * 28, c = data[i], fg = farg(i);
              return marke(14, y, i) + '<path d="M' + f(X(c.real)) + ' ' + y + 'H' + f(X(c.wltp) - 6) + '" stroke="' + fg + '" stroke-width="2"/><circle cx="' + f(X(c.real)) + '" cy="' + y + '" r="6" fill="' + fg + '"/><circle cx="' + f(X(c.wltp)) + '" cy="' + y + '" r="5.5" fill="#0a1222" stroke="' + fg + '" stroke-width="2"/>'
                + text(X(c.real) - 11, y + 4, c.real, 'end');
            }).join('') };
      }
    };
    return bilder[bild]();
  }

  /**
   * De animerade scenerna i de egna vyernas kort (2026-12-22, i stället för staplar): laddkurvan, loppet
   * mellan laddarna, natten hemma och spargrisen. Räckvidden och elpriset har sina egna. Alla mått kommer ur tipsets egna siffror. Den som
   * valt mindre rörelse i systemet får samma bilder stillastående.
   */
  function evTipsScen(t) {
    const rader = t.stapel[1], enhet = t.stapel[0], stilla = matchMedia('(prefers-reduced-motion:reduce)').matches;
    const ror = function (s) { return stilla ? '' : s; };
    const tal = function (n) { return n.toLocaleString('sv-SE', { maximumFractionDigits: 0 }); };
    const text = function (x, y, s, stil) { return '<text x="' + x + '" y="' + y + '" ' + (stil || '') + '>' + s + '</text>'; };
    const bil = evBilSvg;
    const rad2 = function (n) {   // långa namn på två rader, delade vid det mellanslag som ligger närmast mitten
      const o = n.split(' '); let b = 0, d = 99;
      if (n.length <= 11 || o.length < 2) return [n];
      o.forEach(function (_, i) { const a = o.slice(0, i).join(' ').length; if (i && Math.abs(a - n.length / 2) < d) { d = Math.abs(a - n.length / 2); b = i; } });
      return [o.slice(0, b).join(' '), o.slice(b).join(' ')];
    };
    const mitt = 'text-anchor="middle"';
    const scener = {
      vag: function () {
        const v = rader.map(function (r) { return r[1]; }), A = Math.max(-17, Math.min(17, (v[0] - v[1]) / Math.max(v[0], v[1]) * 26));
        const kr = function (n) { return n.toFixed(1).replace('.', ',') + ' kr'; };
        const lagen = [A, A - 2.5, A, A + 2.5, A], dy = function (g) { return 74 * Math.sin(g * Math.PI / 180); };
        const gunga = function (typ, varden) { return ror('<animateTransform attributeName="transform" type="' + typ + '" dur="5s" repeatCount="indefinite" calcMode="spline" keyTimes="0;.25;.5;.75;1" keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1;.4 0 .6 1" values="' + varden.join(';') + '"/>'); };
        const skal = function (x, tecken, sak, farg, i) {
          return '<g transform="translate(' + x + ' ' + (30 + tecken * dy(A)).toFixed(1) + ')">' + gunga('translate', lagen.map(function (g) { return x + ' ' + (30 + tecken * dy(g)).toFixed(1); }))
            + '<path d="M0 0L-26 46M0 0L26 46" stroke="#94a3b8" stroke-width="1.300"/>' + sak + '<path d="M-31 46H31Q26 58 0 58T-31 46z" fill="' + farg + '"/>'
            + text(0, 72, kr(v[i]), mitt + ' font-size="15"') + '</g>';
        };
        const pump = '<rect x="-11" y="16" width="19" height="30" rx="3" fill="#f43f5e"/><rect x="-8" y="20" width="13" height="8" rx="1.500" fill="#0b1220"/><path d="M8 26h4v13q0 3 3 3t3-3V25l-5-5" fill="none" stroke="#fecdd3" stroke-width="2"/><rect x="-13" y="43" width="23" height="3" fill="#9f1239"/>';
        const batteri = '<rect x="-15" y="24" width="28" height="22" rx="4" fill="#0b1220" stroke="#e2e8f0" stroke-width="2"/><rect x="13.500" y="31" width="4" height="8" rx="1.500" fill="#e2e8f0"/><rect x="-12" y="27" width="22" height="16" rx="2" fill="#22c55e">' + ror('<animate attributeName="width" values="4;22;22" keyTimes="0;.7;1" dur="3s" repeatCount="indefinite"/>') + '</rect><path d="M1 27l-7 9h5l-2 7 8-10H0z" fill="#fef08a"/>';
        return '<path d="M120 28V118" stroke="#cbd5e1" stroke-width="5" stroke-linecap="round"/><path d="M92 126q0-9 28-9t28 9z" fill="#94a3b8"/>'
          + '<g transform="rotate(' + (-A).toFixed(1) + ' 120 30)">' + gunga('rotate', lagen.map(function (g) { return (-g).toFixed(1) + ' 120 30'; })) + '<path d="M46 30H194" stroke="#e2e8f0" stroke-width="4.500" stroke-linecap="round"/></g>'
          + '<circle cx="120" cy="30" r="7" fill="#fbbf24" stroke="#78350f" stroke-width="1.500"/>' + skal(46, 1, pump, '#fb7185', 0) + skal(194, -1, batteri, '#4ade80', 1);
      },
      vardag: function () {
        const x80 = 20 + 192 * 0.8, x20 = 20 + 192 * 0.2;
        return '<rect x="14" y="26" width="204" height="60" rx="13" fill="#0b1220" stroke="#e2e8f0" stroke-width="3"/><rect x="219" y="44" width="8" height="24" rx="3" fill="#e2e8f0"/>'
          + '<rect x="20" y="32" width="192" height="48" rx="8" fill="#22c55e" opacity=".13"/>'
          + '<rect x="20" y="32" width="' + (x80 - 20) + '" height="48" rx="8" fill="#22c55e">' + ror('<animate attributeName="width" dur="9s" repeatCount="indefinite" keyTimes="0;.1;.7;.78;1" values="153.6;153.6;38.4;38.4;153.6"/><animate attributeName="fill" dur="9s" repeatCount="indefinite" keyTimes="0;.1;.55;.7;.78;1" values="#22c55e;#22c55e;#a3e635;#f59e0b;#f59e0b;#22c55e"/>') + '</rect>'
          + '<path d="M' + x80 + ' 20V92M' + x20 + ' 20V92" stroke="#fff" stroke-width="1.500" stroke-dasharray="3 4"/>' + text(x80, 15, '80 %', mitt + ' font-size="12"') + text(x20, 15, '20 %', mitt + ' font-size="12"')
          + text((x80 + x20) / 2, 64, tal(rader[0][1]) + ' mil', mitt + ' font-size="24" stroke="#052e16" stroke-width="4" paint-order="stroke"')
          + '<path d="M' + x20 + ' 100v5H' + x80 + 'v-5" fill="none" stroke="#86efac" stroke-width="1.500"/>' + text((x80 + x20) / 2, 119, 'din vardag', 'class="l" ' + mitt) + text(120, 131, 'Hela batteriet: ' + tal(rader[1][1]) + ' mil', 'class="l" ' + mitt);
      },
      jamfor: function () {
        const max = Math.max.apply(null, rader.map(function (r) { return r[1]; })), farg = ['#a78bfa', '#38bdf8', '#fbbf24'];
        return rader.map(function (r, i) {
          const y = 8 + i * 42, x = 4 + r[1] / max * 154;
          return '<rect x="4" y="' + (y + 28) + '" width="196" height="7" rx="3.500" fill="#1e293b"/><path d="M8 ' + (y + 31.5) + 'H196" stroke="#94a3b8" stroke-dasharray="6 6" opacity=".6"/>'
            + '<path d="M6 ' + (y + 31.5) + 'H' + (x + 6).toFixed(1) + '" stroke="' + farg[i] + '" stroke-width="3" stroke-linecap="round" opacity=".75"/>'
            + '<g transform="translate(' + x.toFixed(1) + ' ' + (y + 13) + ')">' + bil(farg[i]) + ror('<animateTransform attributeName="transform" type="translate" dur="1.8s" begin="' + i * 0.2 + 's" calcMode="spline" keyTimes="0;1" keySplines=".2 .7 .2 1" values="4 ' + (y + 13) + ';' + x.toFixed(1) + ' ' + (y + 13) + '"/>') + '</g>'
            + text(6, y + 9, r[0], 'class="l"') + text(238, y + 35, tal(r[1]), 'text-anchor="end" font-size="16" fill="' + farg[i] + '"') + text(238, y + 20, 'mil', 'class="l" text-anchor="end"');
        }).join('');
      },
      vinter: function () {
        const max = rader[0][1], R = function (v) { return v / max * 176; }, farg = ['#fbbf24', '#7dd3fc', '#818cf8'], ikon = ['☀️', '❄️', '🥶'];
        return '<defs><clipPath id="evs-v"><rect x="4" y="4" width="232" height="128" rx="10"/></clipPath></defs><g clip-path="url(#evs-v)"><rect x="4" y="4" width="232" height="128" fill="#0b1a33"/>'
          + rader.map(function (r, i) { return '<circle cx="24" cy="112" r="' + R(r[1]).toFixed(1) + '" fill="' + farg[i] + '" fill-opacity=".13" stroke="' + farg[i] + '" stroke-width="2.200"/>'; }).join('')
          + '<circle cx="24" cy="112" r="20" fill="none" stroke="#fff" stroke-width="1.500" opacity="0">' + ror('<animate attributeName="r" values="10;176" dur="4s" repeatCount="indefinite"/><animate attributeName="opacity" values=".7;0" dur="4s" repeatCount="indefinite"/>') + '</circle>'
          + [[34, 5], [62, 7], [91, 5.6], [118, 8], [147, 6.2], [176, 7.4], [205, 5.2], [226, 6.8]].map(function (f, i) { return '<circle cx="' + f[0] + '" cy="' + (18 + i * 13 % 70) + '" r="' + (1.4 + i % 3 * 0.5) + '" fill="#fff" opacity=".75">' + ror('<animate attributeName="cy" values="-4;138" dur="' + f[1] + 's" begin="-' + i * 0.9 + 's" repeatCount="indefinite"/>') + '</circle>'; }).join('')
          + '<rect x="4" y="120" width="232" height="12" fill="#e0f2fe"/><g transform="translate(8 107)">' + bil('#f8fafc') + '</g></g>'
          + rader.map(function (r, i) { const y = 22 + i * 21; return '<rect x="150" y="' + (y - 14) + '" width="82" height="19" rx="6" fill="#0b1220" opacity=".88"/><circle cx="158" cy="' + (y - 4.5) + '" r="3.500" fill="' + farg[i] + '"/>' + text(166, y, ikon[i] + ' ' + tal(r[1]) + ' mil', 'font-size="12.500"'); }).join('');
      },
      ar: function () {
        const man = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
        return man.map(function (m, i) {
          const v = (i * 30 - 90) * Math.PI / 180, x = (67 + 52 * Math.cos(v)).toFixed(1), y = (67 + 52 * Math.sin(v)).toFixed(1);
          return '<circle cx="' + x + '" cy="' + y + '" r="11" fill="#fbbf24" fill-opacity="' + (stilla ? 0.9 : 0.25) + '" stroke="#fbbf24">' + ror('<animate attributeName="fill-opacity" dur="6s" repeatCount="indefinite" calcMode="discrete" keyTimes="0;' + ((i + 1) / 14).toFixed(3) + '" values=".15;.9"/>') + '</circle>' + text(x, +y + 4, m, mitt + ' font-size="11"');
        }).join('')
          + '<path d="M72 43L52 72h13l-5 21 23-31H69z" fill="#fde047">' + ror('<animate attributeName="opacity" values="1;.55;1" dur="1.4s" repeatCount="indefinite"/>') + '</path>'
          + text(184, 45, tal(rader[0][1]), mitt + ' font-size="27" fill="#fde047"') + text(184, 60, 'kWh på ett år', 'class="l" ' + mitt)
          + '<rect x="140" y="74" width="88" height="40" rx="9" fill="#1e293b" stroke="#fbbf24"/>' + text(184, 93, tal(rader[1][1]) + ' kWh', mitt + ' font-size="16"') + text(184, 107, 'i månaden', 'class="l" ' + mitt);
      },
      kvitton: function () {
        const min = Math.min.apply(null, rader.map(function (r) { return r[1]; })), b = 72, start = 120 - rader.length * 39 + 3;
        return rader.map(function (r, i) {
          const x = start + i * 78, namn = rad2(r[0]), v = r[1] === min && rader.length > 1;
          let tagg = 'M' + x + ' 14V122'; for (let k = 0; k < 8; k++) tagg += 'l4.500 ' + (k % 2 ? 5 : -5) + 'l4.500 ' + (k % 2 ? -5 : 5);
          return '<g>' + ror('<animateTransform attributeName="transform" type="translate" dur=".9s" begin="0s" calcMode="spline" keyTimes="0;1" keySplines=".2 .8 .2 1" values="0 -' + (130 + i * 45) + ';0 0"/>')
            + '<path d="' + tagg + 'V14z" fill="' + (v ? '#ecfdf5' : '#f8fafc') + '"/>' + namn.map(function (n, k) { return text(x + b / 2, 32 + k * 11 + (namn.length < 2 ? 5 : 0), esc(n), mitt + ' font-size="' + Math.min(9.5, 112 / Math.max.apply(null, namn.map(function (q) { return q.length; }))).toFixed(1) + '" fill="#334155"'); }).join('')
            + '<path d="M' + (x + 8) + ' 52h56M' + (x + 8) + ' 88h56" stroke="#94a3b8" stroke-dasharray="3 3"/>' + text(x + b / 2, 76, tal(r[1]) + ' kr', mitt + ' font-size="17" fill="' + (v ? '#15803d' : '#0f172a') + '"')
            + (v ? '<rect x="' + (x + 6) + '" y="95" width="60" height="16" rx="4" fill="none" stroke="#16a34a" stroke-width="1.800" transform="rotate(-5 ' + (x + 36) + ' 103)"/><text x="' + (x + 36) + '" y="107" ' + mitt + ' font-size="10" fill="#15803d" transform="rotate(-5 ' + (x + 36) + ' 103)">BILLIGAST</text>'
              : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(function (k) { return '<rect x="' + (x + 12 + k * 4.4) + '" y="94" width="' + (1 + k * 7 % 3) + '" height="16" fill="#334155"/>'; }).join('')) + '</g>';
        }).join('') + '<rect x="' + (start - 6) + '" y="6" width="' + (rader.length * 78 + 6) + '" height="9" rx="4.500" fill="#334155" stroke="#64748b"/>';
      },
      mil: function () {
        const en = function (n) { return n.toFixed(1).replace('.', ',') + ' kr'; }, min = Math.min.apply(null, rader.map(function (r) { return r[1]; }));
        return '<defs><linearGradient id="evs-m2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#312e81"/><stop offset="1" stop-color="#f97316" stop-opacity=".75"/></linearGradient><clipPath id="evs-mc"><rect x="4" y="4" width="232" height="76" rx="10"/></clipPath></defs><g clip-path="url(#evs-mc)"><rect x="4" y="4" width="232" height="76" fill="url(#evs-m2)"/><circle cx="178" cy="46" r="17" fill="#fde047" opacity=".9"/>'
          + '<path d="M0 58l34-26 30 22 38-30 44 32 36-20 58 26v20H0z" fill="#1e1b4b"/><rect x="0" y="60" width="240" height="20" fill="#1e293b"/><path d="M-20 70H260" stroke="#fde047" stroke-width="2" stroke-dasharray="14 10">' + ror('<animate attributeName="stroke-dashoffset" from="0" to="24" dur=".5s" repeatCount="indefinite"/>') + '</path>'
          + '<g transform="translate(82 45) scale(1.500)">' + bil('#a78bfa') + '</g><path d="M205 62V40" stroke="#e2e8f0" stroke-width="2.500"/><rect x="186" y="24" width="38" height="18" rx="4" fill="#1d4ed8" stroke="#fff" stroke-width="1.500"/>' + text(205, 37, '1 mil', mitt + ' font-size="11"') + '</g>'
          + rader.map(function (r, i) {
            const b = rader.length > 1 ? 112 : 232, x = 4 + i * 120, v = r[1] === min;
            return '<rect x="' + x + '" y="88" width="' + b + '" height="42" rx="9" fill="' + (v ? '#14532d' : '#1e293b') + '" stroke="' + (v ? '#4ade80' : '#64748b') + '"/>' + text(x + b / 2, 103, esc(r[0]), 'class="l" ' + mitt) + text(x + b / 2, 122, en(r[1]), mitt + ' font-size="17"');
          }).join('');
      },
      zoner: function () {
        const min = Math.min.apply(null, rader.map(function (r) { return r[1]; })), max = Math.max.apply(null, rader.map(function (r) { return r[1]; }));
        const grans = { SE1: [2, 34], SE2: [34, 68], SE3: [68, 108], SE4: [108, 134] };
        const farg = function (v) { return max > min ? 'hsl(' + Math.round(140 - 140 * (v - min) / (max - min)) + ' 72% 48%)' : '#22c55e'; };
        return '<defs><clipPath id="evs-z"><path d="M75 3l13 8 5 14-6 7-2 11-13 13-5 12 5 10 5 6-6 8-3 13-7 6-4 11-8 7-6-3-3-14-6-13-1-14 5-15 4-20 8-15 9-17 6-12z"/></clipPath></defs><g clip-path="url(#evs-z)">'
          + rader.map(function (r) { const g = grans[r[0]] || [0, 0]; return '<rect x="20" y="' + g[0] + '" width="90" height="' + (g[1] - g[0]) + '" fill="' + farg(r[1]) + '" stroke="#0b1220" stroke-width="1.500"/>'; }).join('') + '</g>'
          + rader.map(function (r, i) {
            const y = 6 + i * 31, egen = r[2] === '#fbbf24', g = grans[r[0]] || [0, 0], m = (g[0] + g[1]) / 2;
            return '<path d="M' + [80, 66, 60, 50][i] + ' ' + m + 'L122 ' + (y + 13) + '" stroke="' + farg(r[1]) + '" stroke-width="1.500" opacity=".8"/>'
              + '<rect x="122" y="' + y + '" width="112" height="26" rx="8" fill="#0b1220" stroke="' + (egen ? '#fbbf24' : farg(r[1])) + '" stroke-width="' + (egen ? 2.5 : 1.2) + '"/>' + text(131, y + 17.5, r[0], 'font-size="12.500"') + text(226, y + 18, tal(r[1]) + ' kr', 'text-anchor="end" font-size="14" fill="' + farg(r[1]) + '"')
              + (egen ? '<circle cx="' + [80, 66, 60, 50][i] + '" cy="' + m + '" r="4" fill="#fff"/><circle cx="' + [80, 66, 60, 50][i] + '" cy="' + m + '" r="5" fill="none" stroke="#fff" stroke-width="1.500">' + ror('<animate attributeName="r" values="4;13" dur="1.6s" repeatCount="indefinite"/><animate attributeName="opacity" values="1;0" dur="1.6s" repeatCount="indefinite"/>') + '</circle>' + text(164, y + 17, 'du', 'class="l" fill="#fde047"') : '');
          }).join('');
      },
      kurva: function () {
        const max = Math.max.apply(null, t.kurva.map(function (d) { return d[2]; })), X = function (p) { return 12 + p * 2.16; }, Y = function (kw) { return 98 - kw / max * 66; };
        const p = t.kurva.map(function (d) { return [X((d[0] + d[1]) / 2), Y(d[2])]; });
        p.unshift([X(0), p[0][1]]); p.push([X(100), p[p.length - 1][1]]);
        const linje = 'M' + p.map(function (q, i) {
          if (!i) return q[0].toFixed(1) + ' ' + q[1].toFixed(1);
          const m = ((p[i - 1][0] + q[0]) / 2).toFixed(1);
          return 'C' + m + ' ' + p[i - 1][1].toFixed(1) + ' ' + m + ' ' + q[1].toFixed(1) + ' ' + q[0].toFixed(1) + ' ' + q[1].toFixed(1);
        }).join('');
        return '<defs><linearGradient id="evs-k" x1="0" x2="1"><stop offset="0" stop-color="#22c55e"/><stop offset=".72" stop-color="#a3e635"/><stop offset=".84" stop-color="#f59e0b"/><stop offset="1" stop-color="#ef4444"/></linearGradient></defs>'
          + '<path d="' + linje + 'V98H12z" fill="url(#evs-k)" opacity=".24"/><path d="' + linje + '" fill="none" stroke="url(#evs-k)" stroke-width="3.500" stroke-linecap="round"/>'
          + '<path d="M' + X(80) + ' 24V98" stroke="#fff" stroke-dasharray="3 4" opacity=".7"/>' + text(X(80), 18, '80 %', 'text-anchor="middle" font-size="12"')
          + text(14, 18, 'Full fart', 'font-size="12"')
          + '<g><circle r="9" fill="#fde047" opacity=".3"/><circle r="4.500" fill="#fff" stroke="#fde047" stroke-width="2"/>'
          + (stilla ? '' : '<animateMotion dur="7s" repeatCount="indefinite" calcMode="linear" keyPoints="0;.72;1" keyTimes="0;' + (rader[0][1] / (rader[0][1] + rader[1][1])).toFixed(3) + ';1" path="' + linje + '"/>') + '</g>'
          + '<path d="M12 98H228" stroke="#94a3b8" opacity=".5"/>'
          + text(X(42), 116, tal(rader[0][1]) + ' min', 'text-anchor="middle" font-size="16" fill="#86efac"') + text(X(42), 130, '10 till 80 %', 'class="l" text-anchor="middle"')
          + text(X(88), 116, tal(rader[1][1]) + ' min', 'text-anchor="middle" font-size="16" fill="#fca5a5"') + text(X(88), 130, '80 till 100 %', 'class="l" text-anchor="middle"');
      },
      lopp: function () {
        const langst = Math.max.apply(null, rader.map(function (r) { return r[1]; })), kort = Math.min.apply(null, rader.map(function (r) { return r[1]; })), h = 114 / rader.length;
        const ut = '<defs><pattern id="evs-m" width="8" height="8" y="12" x="184" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#0b1220"/><path d="M0 0h4v4H0zM4 4h4v4H4z" fill="#f1f5f9"/></pattern></defs><rect x="184" y="12" width="8" height="114" fill="url(#evs-m)"/>';
        return '<rect x="6" y="12" width="186" height="114" rx="8" fill="#0b1220" opacity=".75"/>' + ut + rader.map(function (r, i) {
          const y = 12 + h * i, m = y + h / 2, klar = (r[1] / langst * 0.8).toFixed(3), vann = r[1] === kort && kort < langst;
          return (i ? '<path d="M10 ' + y + 'H182" stroke="#fde047" stroke-width="1.500" stroke-dasharray="9 8" opacity=".6"/>' : '')
            + text(14, m - 9, r[0], 'font-size="11.500" fill="#cfe0ff"')
            + '<g transform="translate(' + (stilla ? 12 + 134 * kort / r[1] : 146) + ' ' + (m - 4) + ')">' + bil(['#f87171', '#38bdf8', '#a78bfa'][i])
            + ror('<animateTransform attributeName="transform" type="translate" dur="6s" repeatCount="indefinite" calcMode="linear" keyTimes="0;' + klar + ';1" values="12 ' + (m - 4) + ';146 ' + (m - 4) + ';146 ' + (m - 4) + '"/>') + '</g>'
            + text(198, m + 2, tal(r[1]), 'font-size="17" fill="' + (vann ? '#86efac' : '#fff') + '"') + text(198, m + 15, vann ? 'min 🏆' : 'min', 'class="l"');
        }).join('');
      },
      natt: function () {
        const andel = Math.min(1, rader[0][1] / rader[1][1]), stjarnor = [[22, 22], [48, 42], [74, 16], [103, 34], [131, 14], [160, 38], [186, 18], [214, 44], [88, 54], [226, 14]];
        const bana = 'M18 58Q120 -26 222 58';
        return '<defs><linearGradient id="evs-n" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1e1b4b"/><stop offset="1" stop-color="#4c1d95"/></linearGradient></defs><rect x="4" y="4" width="232" height="126" rx="10" fill="url(#evs-n)"/>'
          + stjarnor.map(function (s, i) { return '<circle cx="' + s[0] + '" cy="' + s[1] + '" r="' + (1 + i % 3 * 0.4) + '" fill="#fff" opacity=".8">' + ror('<animate attributeName="opacity" values=".9;.2;.9" dur="' + (2 + i % 4 * 0.7) + 's" repeatCount="indefinite"/>') + '</circle>'; }).join('')
          + '<g' + (stilla ? ' transform="translate(120 16)"' : '') + '><circle r="15" fill="#fef9c3" opacity=".16"/><path d="M3-9a9 9 0 1 0 6 12A8 8 0 0 1 3-9z" fill="#fef3c7"/>' + ror('<animateMotion dur="8s" repeatCount="indefinite" path="' + bana + '"/>') + '</g>'
          + '<rect x="4" y="104" width="232" height="26" fill="#0b1026"/>'
          + '<path d="M16 104V72l24-19 24 19v32z" fill="#1e293b"/><path d="M11 75l29-24 29 24" fill="none" stroke="#a78bfa" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><rect x="25" y="78" width="13" height="12" rx="2" fill="#fde68a"/><rect x="45" y="82" width="11" height="22" rx="2" fill="#475569"/>'
          + '<rect x="67" y="80" width="9" height="15" rx="2.500" fill="#38bdf8"/><path d="M76 90q14 17 26 5" fill="none" stroke="#0b1220" stroke-width="4"/><path d="M76 90q14 17 26 5" fill="none" stroke="#fde047" stroke-width="2" stroke-dasharray="5 5">' + ror('<animate attributeName="stroke-dashoffset" from="10" to="0" dur=".5s" repeatCount="indefinite"/>') + '</path>'
          + '<g transform="translate(100 75) scale(1.900)">' + bil('#a78bfa') + '</g>'
          + '<rect x="184" y="78" width="38" height="18" rx="4" fill="#0b1220" stroke="#e2e8f0" stroke-width="1.800"/><rect x="222.500" y="83" width="4" height="8" rx="1.500" fill="#e2e8f0"/><rect x="187" y="81" width="' + (32 * andel).toFixed(1) + '" height="12" rx="2" fill="#22c55e">' + ror('<animate attributeName="width" values="1;' + (32 * andel).toFixed(1) + '" dur="8s" repeatCount="indefinite"/>') + '</rect>'
          + text(120, 63, '+' + tal(rader[0][1]) + ' mil', 'text-anchor="middle" font-size="21"') + text(12, 121, '22:00', 'class="l"') + text(120, 121, andel >= 1 ? 'fullt batteri på morgonen' : 'av ' + tal(rader[1][1]) + ' mil på fullt batteri', 'class="l" text-anchor="middle"') + text(228, 121, '06:00', 'class="l" text-anchor="end"');
      },
      spara: function () {
        const a = rader[0], b = rader[1], skillnad = b ? Math.abs(b[1] - a[1]) : 0, billig = b && b[1] < a[1] ? b : a;
        const mynt = '<circle r="8" fill="#fbbf24" stroke="#b45309" stroke-width="1.500"/><text y="3.600" text-anchor="middle" font-size="9.500" fill="#78350f">kr</text>';
        return [0, 1, 2].map(function (i) {
          return '<g transform="translate(62 ' + (stilla ? 18 + i * 9 : -12) + ')">' + mynt + ror('<animateTransform attributeName="transform" type="translate" dur="2.700s" begin="' + (i * 0.9 - 2.7) + 's" repeatCount="indefinite" calcMode="spline" keySplines=".5 0 1 .6" keyTimes="0;1" values="62 -12;62 58"/>') + '</g>';
        }).join('')
          + '<path d="M92 63l9-13 6 17z" fill="#f472b6"/><ellipse cx="66" cy="80" rx="41" ry="30" fill="#f9a8d4"/><ellipse cx="60" cy="71" rx="29" ry="17" fill="#fff" opacity=".18"/><path d="M41 103v15h10v-10M79 108v10h10v-15" fill="#ec4899"/><path d="M26 76q-10-2-9-10t8-4" fill="none" stroke="#ec4899" stroke-width="3" stroke-linecap="round"/>'
          + '<rect x="50" y="50.500" width="24" height="4.500" rx="2.200" fill="#831843"/><rect x="99" y="73" width="13" height="18" rx="6" fill="#ec4899"/><circle cx="105.500" cy="79" r="1.500" fill="#831843"/><circle cx="105.500" cy="85" r="1.500" fill="#831843"/><circle cx="88" cy="73" r="2.600" fill="#1f2937"/>'
          + (skillnad ? text(178, 34, tal(skillnad) + ' kr', 'text-anchor="middle" font-size="25" fill="#fde047"') + text(178, 49, 'sparar du i månaden', 'class="l" text-anchor="middle"') : text(178, 42, 'Per månad', 'text-anchor="middle" font-size="14"'))
          + rader.map(function (r, i) {
            const y = 60 + i * 35, v = r === billig;
            return '<rect x="126" y="' + y + '" width="106" height="30" rx="8" fill="' + (v ? '#14532d' : '#1e293b') + '" stroke="' + (v ? '#4ade80' : '#64748b') + '"/>' + text(179, y + 12, esc(r[0]), 'class="l" text-anchor="middle"') + text(179, y + 26, tal(r[1]) + ' kr', 'text-anchor="middle" font-size="13.500"');
          }).join('');
      }
    };
    return '<svg class="ev-tscen" viewBox="0 0 240 134" role="img" aria-label="' + esc(rader.map(function (r) { return r[0] + ': ' + tal(r[1]) + ' ' + enhet; }).join(', ')) + '">' + scener[t.scen]() + '</svg>';
  }

  /** En liten bil från sidan i SVG, 36 bred och 16 hög, med fronten åt höger. */
  function evBilSvg(farg) {
    return '<path d="M1 12.500V9q0-2 3-2.500l4-.5 4-4q1.500-1.500 4-1.500h6q2.500 0 4 1.500l3.500 4 4 .8q2.500.5 2.500 3v2.700z" fill="' + farg + '"/><path d="M11 6l3-3q.8-.8 2-.8h1.500V6zM19.500 2.200H22q1.200 0 2 .8L26.500 6h-7z" fill="#0b1730"/>'
      + '<circle cx="9" cy="12.500" r="3.300" fill="#0b1220" stroke="#cbd5e1" stroke-width="1.200"/><circle cx="28" cy="12.500" r="3.300" fill="#0b1220" stroke="#cbd5e1" stroke-width="1.200"/>';
  }

  /** [[namn, värde, färg?], ...] som pelare med höjden räknad från noll. */
  function evPelare(rader, enhet) {
    const max = Math.max.apply(null, rader.map(function (r) { return r[1]; })) || 1;
    return '<span class="ev-p3">' + rader.map(function (r, i) {
      return '<span class="ev-p3-del"' + (r[2] ? ' style="--ton:' + r[2] + '"' : '') + '><span class="ev-p3-scen"><b>' + r[1].toLocaleString('sv-SE') + ' ' + esc(enhet) + '</b>'
        + '<span class="ev-pelare" aria-hidden="true" style="--i:' + i + ';--h:' + Math.max(0.05, r[1] / max).toFixed(3) + '"><i></i><i></i><i></i></span></span><span>' + esc(r[0]) + '</span></span>';
    }).join('') + '</span>';
  }

  /**
   * Elpriset omräknat till den egna bilen: hela batteriet, en mil och samma laddning i andra elzoner.
   *
   * @param L elprisLaget()
   * @param zoner spotpriset per elzon, eller null
   * @param snitt riksnittet för snabbladdning i kr/kWh, när närmaste laddaren saknar pris
   */
  function evElprisKort(bil, L, zoner, snitt) {
    if (L.hemma == null) return [];
    const b = bil.batteryKwh, mil = verkligaMil(bil.rangeKm), nara = L.st && L.st.kr > 0, publik = nara ? L.st.kr : snitt || null, publikNamn = nara ? 'Närmaste laddare' : 'Snabbladdare, snitt', GRON = '#22c55e', BLA = '#60a5fa';
    const natt = L.eget == null && L.billigast && L.billigast.kr != null && L.billigast.kr < L.hemma ? L.billigast : null;
    const rad = function (namn, kr, farg) { return [namn, Math.round(b * kr), farg]; };
    const batteri = [rad(L.eget != null ? 'Hemma, ditt pris' : 'Hemma nu', L.hemma, GRON)];
    if (natt) batteri.push(rad('Hemma ' + natt.nar + ' kl ' + natt.kl, natt.kr, '#86efac'));
    if (publik) batteri.push(rad(publikNamn, publik, BLA));
    const spar = publik ? Math.round(b * (publik - L.hemma)) : 0;
    const kort = [{ scen: 'kvitton', ikon: '🔋', ton: GRON, rubrik: 'Fylla hela batteriet', text: b.toLocaleString('sv-SE') + ' kWh från tomt till fullt. '
      + (spar > 0 ? 'Hemma sparar du ungefär ' + spar + ' kr.' : spar < 0 ? 'Laddaren är ungefär ' + -spar + ' kr billigare just nu.' : ''), stapel: ['kr', batteri] }];
    if (mil) {
      const perMil = function (kr) { return Math.round(b / mil * kr * 10) / 10; }, rader = [['Hemma', perMil(L.hemma), GRON]];
      if (publik) rader.push([publikNamn, perMil(publik), BLA]);
      kort.push({ scen: 'mil', ikon: '🛣️', ton: '#a78bfa', rubrik: 'Köra en mil', text: 'Bilen drar ungefär ' + (b / mil).toLocaleString('sv-SE', { maximumFractionDigits: 1 }) + ' kWh per mil.', stapel: ['kr', rader] });
    }
    if (L.eget == null && zoner && zoner.length >= 2) kort.push({ scen: 'zoner', ikon: '🗺️', ton: '#fbbf24', rubrik: 'Samma batteri i andra elzoner', text: 'Hemma, just nu. Du räknas i ' + L.zon + '.',
      stapel: ['kr', zoner.slice().sort(function (x, y) { return x.zone < y.zone ? -1 : 1; }).map(function (z) {
        return rad(z.zone, z.zone === L.zon ? L.hemma : hemmaprisKr(z.spot, L.skattKr, L.elnatKr), z.zone === L.zon ? '#fbbf24' : '#64748b');
      })] });
    return kort;
  }

  /** Pelare när namnen får plats bredvid varandra på ett smalt kort, annars liggande staplar. */
  function evDiagram(rader, enhet) {
    return (rader.length <= 3 && rader.every(function (r) { return r[0].length <= 34 / rader.length; }) ? evPelare : evStaplar)(rader, enhet);
  }

  /** Skriver bara när innehållet ändrats, annars växer pelarna om vid varje omräkning. */
  function evFyll(el, html) {
    if (el.evHtml === html) return;
    el.evHtml = html;
    el.innerHTML = html;
  }

  // Korten lutar mot pekaren. Lyssnaren sitter på #ev-output, för korten byts ut hela tiden.
  (function lutaKort() {
    const ut = document.getElementById('ev-output');
    if (!ut || !window.matchMedia || !matchMedia('(hover:hover)').matches || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
    let kort = null;
    const rak = function () { if (kort) { kort.style.removeProperty('--rx'); kort.style.removeProperty('--ry'); kort = null; } };
    ut.addEventListener('pointermove', function (e) {
      const k = e.target.closest('.ev-k3');
      if (k !== kort) rak();
      if (!k) return;
      const r = k.getBoundingClientRect();
      kort = k;
      k.style.setProperty('--ry', ((e.clientX - r.left) / r.width * 14 - 7).toFixed(1) + 'deg');
      k.style.setProperty('--rx', (5 - (e.clientY - r.top) / r.height * 10).toFixed(1) + 'deg');
    });
    ut.addEventListener('pointerleave', rak);
  })();

  /** Fyller laddsidan med siffror. Körs när reglagen, laddsättet, elpriset eller körsträckan ändras. */
  window.evLaddRita = function evLaddRita() {
    evBytaRita();
    evPlatsRita();
    const bil = evBil(), hylla = document.getElementById('ev-lad-satt');
    if (!bil || !hylla) return;
    const $ = function (id) { return document.getElementById(id); };
    const fran = +$('ev-calc-from').value, till = +$('ev-calc-to').value, kwh = bil.batteryKwh * (till - fran) / 100;
    const kr = function (n) { return n.toFixed(2).replace('.', ','); };
    const tal = function (n) { return n.toLocaleString('sv-SE', { maximumFractionDigits: 1 }); };
    const L = elprisLaget(), calc = state.lastCalc || {}, dc = evSnabbladdare(), snitt = (state.laddpriser && state.laddpriser.avgNationalKr) || null;
    const pris = { hemma: L.hemma, publik: calc.krPerKwh != null ? calc.krPerKwh : null, snitt: snitt, bensin: evBensinpris(), liter: evBytaVal().liter };
    const ac = evPublikLaddare(bil), lista = evLaddSatt(bil, fran, till, dc, pris, ac);
    if (!ac && L.nyckel) hamtaPublikaLaddare(L.nyckel);
    const med = function (id) { return lista.find(function (s) { return s.id === id; }); };
    const valt = med(state.laddSatt) || med('publik');   // publik laddare är förvald (2026-12-22)
    const langst = Math.max.apply(null, lista.map(function (s) { return s.min; }));
    const krText = function (s) { return s.kr == null ? '–' : s.kr === 0 ? 'Gratis' : '~' + s.kr + ' kr'; };

    const fokus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.satt : null;
    hylla.innerHTML = lista.map(function (s) {
      return '<button type="button" data-satt="' + s.id + '" aria-pressed="' + (s === valt) + '" onclick="evValjLaddsatt(\'' + s.id + '\')"><i aria-hidden="true">' + s.ikon + '</i>'
        + '<span class="ev-lad-namn">' + s.namn + '<small>' + (s.info ? esc(s.info) : tal(s.kw) + ' kW') + '</small></span>'
        + '<span class="ev-lad-stapel"><em style="width:' + Math.max(2, s.min / langst * 100).toFixed(1) + '%"></em></span>'
        + '<b>' + evTid(s.min) + '</b><b class="ev-lad-kr">' + krText(s) + '</b></button>';
    }).join('');
    if (fokus) { const f = hylla.querySelector('[data-satt="' + fokus + '"]'); if (f) f.focus({ preventScroll: true }); }

    // Fler kW ger en tjockare och snabbare ström i kabeln, och batteriet fylls fortare.
    const styrka = Math.min(1, Math.log10(valt.kw / 2) / Math.log10(175)), kort = $('ev-calc-card');
    kort.style.setProperty('--strale', (4 + styrka * 17).toFixed(1));
    kort.style.setProperty('--fart', (1.1 - styrka * 0.75).toFixed(2) + 's');
    kort.style.setProperty('--fyll', (11 - styrka * 8.5).toFixed(1) + 's');
    const x = function (p) { return 26 + 332 * p / 100; };
    $('ev-lad-fore').setAttribute('width', x(fran) - 26);
    $('ev-lad-fyll').setAttribute('x', x(fran));
    $('ev-lad-fyll').setAttribute('width', x(till) - x(fran));
    $('ev-lad-pct').textContent = fran + ' → ' + till + ' %';
    $('ev-lad-kw').textContent = tal(valt.kw) + ' kW';
    $('ev-lad-skarm').textContent = tal(valt.kw);
    $('ev-lad-kw-text').textContent = valt.hemma ? 'Hemma går det långsammare, men bilen står ju ändå.'
      : valt.id === 'publik' ? (ac && ac.kw > valt.kw ? 'Bilen bestämmer. Laddaren klarar ' + tal(ac.kw) + ' kW.' : 'Vanlig publik laddare.')
      : valt.id === 'max' ? 'Det mesta bilen kan ta emot.'
      : valt.kw < bil.maxDcKw ? 'Laddaren bestämmer. Bilen klarar ' + tal(bil.maxDcKw) + ' kW.'
      : 'Bilen bestämmer. Laddaren klarar ' + tal(dc.maxEffKw) + ' kW.';
    $('ev-lad-kwh').textContent = tal(kwh) + ' kWh';
    const mil = verkligaMil(bil.rangeKm), plus = mil ? Math.round(mil * (till - fran) / 100) : null;
    $('ev-lad-kwh-text').textContent = 'Batteriet rymmer ' + tal(bil.batteryKwh) + ' kWh' + (mil ? ', ungefär ' + mil + ' mil.' : '.');

    const klar = new Date(Date.now() + valt.min * 60000);
    const dagar = Math.round((new Date(klar).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
    const klarText = klar.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }) + (dagar === 1 ? ' i morgon' : dagar > 1 ? ' om ' + dagar + ' dagar' : '');
    const ruta = function (varde, text, farg) { return '<div><strong style="color:' + farg + '">' + varde + '</strong><span>' + text + '</span></div>'; };
    let not;
    if (valt.hemma) {
      const b = L.billigast;
      not = L.hemma == null ? '💡 Hämtar elpriset i ' + L.zon + '…'
        : '💡 ' + (L.eget != null ? 'Ditt elpris: ' + kr(L.eget) : 'Elpriset i ' + L.zon + ' nu: ~' + kr(L.hemma)) + ' kr/kWh allt inräknat.'
          + (L.eget == null && b && b.kr != null && b.kr < L.hemma ? ' Billigast ' + b.nar + ' kl ' + b.kl + ': ~' + Math.round(kwh * b.kr) + ' kr.' : '');
      not += ' <button type="button" data-hubb="Elpriset">Elpris och elzon</button>';
    } else if (valt.id === 'publik') {
      not = ac ? '📍 ' + esc(ac.namn) + ', ' + ac.km.toFixed(1).replace('.', ',') + ' km bort. ' + kr(ac.kr) + ' kr/kWh.' + (ac.antal > 1 ? ' ' + ac.antal + ' laddare.' : '')
          + (ac.park ? '<br>🅿️ ' + esc(ac.park.text) + '.' : '')
        : !L.nyckel ? '📍 Tillåt plats eller skriv din ort, så visas en publik laddare nära dig.'
        : state.publikaLaddare && state.publikaLaddare.nyckel === L.nyckel ? '📍 Ingen publik laddare med känt pris hittades i närheten.' : '📍 Söker publik laddare …';
    } else if (valt.id === 'max') {
      not = '🚀 Kräver en laddare på minst ' + tal(bil.maxDcKw) + ' kW.' + (snitt ? ' Kostnaden är räknad på riksnittet ' + kr(snitt) + ' kr/kWh.' : '')
        + (dc || !L.nyckel || L.reservFel ? '' : L.reservKlar ? ' Ingen snabbladdare med känt pris hittades inom 15 km.' : ' Söker närmaste snabbladdare …');
    } else {
      not = '📍 ' + esc(dc.name) + ', ' + dc.distanceKm.toFixed(1).replace('.', ',') + ' km bort. ' + (calc.krPerKwh === 0 ? 'Gratis.'
        : calc.krPerKwh != null ? kr(calc.krPerKwh) + ' kr/kWh' + (calc.prisSnitt ? ' (svenskt snittpris, laddarens pris saknas).' : '.') : 'Priset saknas.');
    }
    const kurva = valt.hemma || valt.id === 'publik' ? null : dcLaddtidMin(bil.batteryKwh, fran, till, bil.maxDcKw, valt.id === 'max' ? null : dc.maxEffKw);
    if (kurva && kurva.over80Min > 0) not += '<br>🐢 Över 80 % går laddningen långsamt: den biten tar ~' + evTid(kurva.over80Min) + '.';
    $('ev-calc-result').innerHTML = '<div class="ev-lad-rutor">' + ruta(evTid(valt.min), 'klar ' + klarText + ' om du börjar nu', '#93c5fd')
      + ruta(krText(valt), plus && valt.kr ? 'ungefär ' + tal(valt.kr / plus) + ' kr per mil' : 'kostnad', '#86efac')
      + (plus ? ruta('~' + plus + ' mil', 'mer räckvidd', '#c4b5fd') : '') + '</div><div class="ev-lad-not">' + not + '</div>';

    const milFalt = $('ev-daily-mil');
    evFyll($('ev-lad-tips'), evTipsrutor(evBilTips(bil, pris, milFalt ? parseFloat(milFalt.value) : 0).filter(function (t) { return t.omrade !== 'rackvidd'; })));
  };
  window.evValjLaddsatt = function evValjLaddsatt(id) { state.laddSatt = id; window.evLaddRita(); };

  /**
   * Nybörjarguiden på video (2026-12-19, på användarens begäran): EV-olutions genomgång, med en
   * knapp per kapitel. Rubrikerna är kanalens egna kapitel översatta. Vad som sägs i videon
   * återges inte här, det är bara titeln, beskrivningen och kapitlen som är lästa.
   */
  function buildVideoguide() {
    const url = 'https://www.youtube.com/watch?v=FTq3NMq26WI';
    const kapitel = [[88, 'Räckvidd i kyla'], [197, 'Olika sätt att ladda'], [310, 'kW mot kWh'], [367, 'Vad laddningen kostar'],
      [444, 'Förbrukning'], [689, 'Köra med en pedal'], [960, 'Batteriets livslängd'], [1094, 'Myten om kylan'], [1171, 'Innan du köper']];
    const lank = function (t) { return 'href="' + url + (t ? '&amp;t=' + t + 's' : '') + '" target="_blank" rel="noopener"'; };
    return '<div class="ev-vid ev-tips ev-hel ev-vg" data-kanal="Vardag med elbil" style="--ton:#fb7185"><span class="ev-vid-kort">'
      + '<span class="ev-nyh-topp"><span class="ev-nyh-ikon" aria-hidden="true">🎬</span><span class="ev-nyh-amne">Ny med elbil? Videon som går igenom allt</span></span>'
      + '<span class="ev-vg-rad"><a class="ev-vg-bild" ' + lank(0) + ' aria-label="Spela videon på YouTube">'
      + '<img src="https://i.ytimg.com/vi/FTq3NMq26WI/mqdefault.jpg" alt="" loading="lazy" decoding="async"><span class="ev-vid-play" aria-hidden="true">▶</span></a>'
      + '<span class="ev-vg-info"><strong class="ev-vg-titel">Allt jag önskar att jag hade vetat innan jag köpte elbil</strong>'
      + '<span class="ev-tips-text">Svar från någon som kört elbil i <strong>sju år</strong> och över <strong>20 000 mil</strong> i Quebec, där vintern ofta når <strong>30 minusgrader</strong>. Hoppa direkt till det du undrar över:</span>'
      + '<span class="ev-vg-kapitel">' + kapitel.map(function (k) {
          return '<a ' + lank(k[0]) + '><small>' + Math.floor(k[0] / 60) + ':' + String(k[0] % 60).padStart(2, '0') + '</small> ' + k[1] + '</a>';
        }).join('') + '</span>'
      + '<span class="ev-vid-meta">EV-olution · 22 min · på engelska · inspelad i Kanada, så kostnaderna gäller inte här. Svensk text: kugghjulet i spelaren › Undertexter › Översätt automatiskt › Svenska</span></span></span></span></div>';
  }

  /** Ämnena i kartan, i den ordning de ligger runt mitten. En funktion, för första vyn ritas innan skriptet läst klart. */
  function evAmnen() { return [
    { namn: 'Laddning', ikon: '⚡', ton: '#22c55e' }, { namn: 'Räckvidd & batteri', ikon: '🔋', ton: '#38bdf8' },
    { namn: 'Pris & bransch', ikon: '💰', ton: '#fbbf24' }, { namn: 'Nya bilar & tester', ikon: '🚗', ton: '#fb923c' },
    { namn: 'Regler & skatt', ikon: '⚖️', ton: '#a78bfa' }, { namn: 'Säkerhet & fel', ikon: '🛠️', ton: '#f87171' },
    { namn: 'Vardag med elbil', ikon: '🏡', ton: '#2dd4bf' }
  ]; }

  /**
   * Vilket ämne en text hör till. Första träffen vinner: det smala före det breda, för nästan
   * alla elbilstexter nämner både batteri och laddning.
   *
   * @param typ 'tips', 'nyhet' eller 'video'; avgör var en text utan träff hamnar
   */
  function evAmne(text, typ) {
    const t = text.replace(/<[^>]*>/g, '');
    if (/battericell/i.test(t)) return 'Räckvidd & batteri';
    if (/krasch|krock|återkall|på verkstad|brand|brinn|rattlös|förarstöd|robotaxi|självkör|översvämm|12-volt|bromsfel|konstruera om|dödsdom|garantistrid|småfel/i.test(t)) return 'Säkerhet & fel';
    if (/V2[LH]|reservkraft|B-läget|campingläge|byggström|taktält|takbox|\bdäck\b|servicen|garage klarar|fördelarna med elbil|kört elbil i/i.test(t)) return 'Vardag med elbil';
    if (/snabbladd|laddbox|laddar? hemma|hemmaladd|laddnätverk|laddpunkt|laddkurva|laddeffekt|laddstopp|ladda elbil|stolpe|elpris|elsystem|spotpris|(?:kr|öre)\/kWh|supercharger|\d kW\b/i.test(t)) return 'Laddning';
    if (/\bEU\b|Euro 7/.test(t) || /regler|\bskatt|premie|utsläpp|förbud|förbjud|böter|godkänn|domstol|polis|tvång/i.test(t)) return 'Regler & skatt';
    // Ett test eller en ny bil är det även när priset nämns, och en affär även när milen nämns.
    if (typ !== 'tips' && (/provkör|\btest(?:et)? av\b|\btest:|begagnattest|recension|första titt|\bmissar\b/i.test(t) || /^Nya [A-ZÅÄÖ]/.test(t))) return 'Nya bilar & tester';
    if (/fynd|nypris|nyregistr|mest såld|begagnatmarknad|begagnade elbilar|personbilar|batterijätt/i.test(t)) return 'Pris & bransch';
    if (/räckvidd|batteri|WLTP|förbrukning|kyla|vinter|\d mil\b/i.test(t)) return 'Räckvidd & batteri';
    if (/pris|\bkr\b|kronor|leas|försälj|såld|sälj|marknad|fabrik|lager|julstopp|kris|median|miljard|miljon|bilindustri|konkurs|garanti|begagnad|billig|\brea\b|läggs? ner|klubban|auktion|flest bilar|överleva|hur många är elbilar|köpa bil/i.test(t)) return 'Pris & bransch';
    return { tips: 'Vardag med elbil', nyhet: 'Nya bilar & tester', video: 'Nya bilar & tester' }[typ];
  }

  /**
   * Utforska ämnen (2026-12-19): en karta med sju ämnen och under den allt om det valda, oavsett
   * om det är en guide, ett tips, en nyhet eller en video. Förut låg tipsen, nyheterna och
   * videorna i var sin flik, och den som undrade över laddning fick leta på tre ställen.
   *
   * Utan valt ämne visas dagens tips, bildguiden och ett smakprov ur varje ämne. Kort och rubriker
   * som bara hör till det ena läget bär data-lage, och evInitVagg visar rätt uppsättning.
   *
   * Dagens tips är AI-faktat om bilen man sökt på, annars ett tips som nattrutinen skrivit i natt,
   * annars turas de fasta tipsen om med ett per dag.
   */
  function buildFunfactHtml(funFact) {
    let funfactHtml = "";
    {
      const staticFacts = [
        // De tidsbundna raderna (säljtoppar, prognoser, Årets Bil, marknadsandelar) flyttades
        // 2026-09-27 till CarAdvice morgonfix/laddtips.json: där har de ett datum, faller bort efter
        // 180 dagar och förnyas av nattrutinen. Här står bara det som inte åldras.
        { icon: '🌍', text: 'IONITY är Europas snabbaste offentliga laddnätverk med upp till <strong>350 kW</strong> per laddpunkt. I Norden finns 100+ stationer längs motorvägarna.' },
        { icon: '🔌', text: 'Vattenfall InCharge är ett av Nordens största laddnätverk med över <strong>33 000 laddpunkter</strong> i Sverige, Norge, Danmark och Finland.' },
        { icon: '❄️', text: 'På kall vinterdag kan räckvidden minska med <strong>20–40%</strong> jämfört med WLTP. Värm bilen medan den laddar för att spara batterienergi.', stapel: ['% av räckvidden', [['Sommar',100],['Kall vinterdag, bäst',80],['Kall vinterdag, sämst',60]]] },
        { icon: '⚡', text: 'Tesla öppnade sitt Supercharger-nätverk för andra elbilsmärken i Sverige <strong>2023</strong>. CCS (Combo) är Europas dominerande DC-laddstandard.' },
        // Nedan: hämtade ur CarAdvice-insikterna (samma skrapade motorpress som bilkortens
        // "Vad experterna säger"). Bara laddningsrelevanta rader om bilar som går att köpa —
        // kommande modeller hör hemma i CarAdvice kommande-kö, inte i en publik faktakarusell.
        { icon: '⏱️', text: 'Låg förbrukning slår stort batteri på långresa: <strong>Mercedes CLA 250+</strong> drar bara <strong>16,5 kWh/100 km</strong> och klarar därför 80 mil med ett enda laddstopp på <strong>14 minuter</strong> (Vi Bilägare).' },
        { icon: '🔋', text: '<strong>Volvo EX30</strong> tar sig 80 mil på totalt <strong>59 minuters</strong> laddning och håller sig under 20 kWh/100 km – ett bra riktvärde för hur mycket laddtid en långresa faktiskt kostar (Vi Bilägare).' },
        // ID. Cross ar ett MEDVETET undantag fran urvalsregeln ovan och ska INTE tas bort som
        // "kommande modell". Den lanseras hosten 2026 och vi ar i mitten av augusti - det ar
        // veckor bort, inte ar, sa tipset hinner knappt bli fel innan bilen star hos handlarna.
        // Togs bort 08-14 och lades tillbaka samma dag av just det skalet. Gransen gar vid
        // modeller som ligger LANGT bort eller aldrig kommer hit (EX60, Cupra Raval).
        { icon: '🏠', text: 'Nya elbilar blir reservkraft: <strong>Volkswagen ID. Cross</strong> har både <strong>V2L</strong> (upp till 3,6 kW till externa prylar) och <strong>V2H</strong> som standard – bilen kan alltså mata ström tillbaka till hemmet (Teknikens Värld / Vi Bilägare).' },
        { icon: '⚡', text: '800 volt sprider sig nedåt i prisklasserna: <strong>BYD Atto 3 Evo</strong> fick större batteri och 800 V-laddning, och maxeffekten steg från <strong>88 kW till 220 kW</strong> (Elbilen).', stapel: ['kW', [['Före',88],['Efter',220]]] },
        { icon: '🛞', text: 'Praktiskt knep i backarna: <strong>B-läget</strong> motorbromsar och laddar batteriet i stället för att elda upp farten i bromsarna. I Volvo XC40 uppges det ge <strong>en till två mils</strong> extra räckvidd – och mindre slitage på bromsbeläggen (CarUp).' },
        { icon: '🛣️', text: 'Längst på en laddning: <strong>Mercedes EQS 450+</strong> klarar <strong>925 km</strong> enligt WLTP – men räkna med mindre i verklig fart och kyla, WLTP mäts i betydligt snällare förhållanden (CarUp).' },
        // Andra omgången ur CarAdvice-insikterna (08-14). Samma urvalsregel som ovan. Fem av
        // dem slår ihop flera insiktsrader till ETT tips: batterihälsan är fem rader ur samma
        // CarUp-studie och testräckvidderna tre ur samma AMS-test — en rad per bil hade fyllt
        // karusellen med samma faktum om och om igen.
        { icon: '🔌', text: 'Laddbox är ingen lyx: <strong>Mercedes CLA 350 EQ</strong> tappar <strong>över 24 %</strong> av den tillförda energin i laddförluster när den laddas i ett vanligt hushållsuttag. Förlusterna skiljer sig dessutom mellan bilar – <strong>Hyundai Ioniq</strong> hade de största av fem testade elbilar i ADAC:s mätning (Vi Bilägare).', stapel: ['%', [['Ur vägguttaget',100],['Fram till batteriet',76]]] },
        { icon: '🩺', text: 'Batteriet håller bättre än ryktet: efter <strong>10 000 mil</strong> hade <strong>Kia e-Niro</strong> i snitt <strong>97,25 %</strong> av kapaciteten kvar, <strong>Hyundai Kona Electric</strong> 97,18 %, <strong>Kia EV6</strong> 95,95 %, <strong>Volvo XC40 Recharge</strong> 94,70 % och <strong>BMW i3</strong> knappt 94 % (CarUp).', stapel: ['% kvar', [['Kia e-Niro',97.25],['Hyundai Kona',97.18],['Kia EV6',95.95],['Volvo XC40',94.7],['BMW i3',94]]] },
        { icon: '📜', text: 'Läs batterigarantins finstil: <strong>Nissan Leaf</strong> har åtta år eller 16 000 mil på kapaciteten – men <strong>bara fem år eller 10 000 mil</strong> för enstaka battericellfel. Samtidigt har farhågan om batteribyte efter 6–7 år kommit på skam: livslängden liknar i dag bensin- och dieselbilars (Vi Bilägare / Auto Motor & Sport).', stapel: ['års garanti', [['Kapaciteten',8],['Enstaka cellfel',5]]] },
        { icon: '📏', text: 'Planera efter uppmätt räckvidd, inte WLTP: i Auto Motor & Sports test kom <strong>BMW iX3 50 xDrive</strong> <strong>502 km</strong> (108,7 kWh), <strong>Mercedes GLC 400 4Matic EQ</strong> 455 km (94 kWh) och <strong>Porsche Macan 4S</strong> 401 km (94,9 kWh).', stapel: ['km', [['BMW iX3',502],['Mercedes GLC',455],['Porsche Macan 4S',401]]] },
        // Carups tre underskattade elbilar (2026-12-26, på användarens begäran):
        // https://carup.se/3-mest-underskattade-elbilarna-under-200-000-kr/
        { icon: '💎', text: 'Underskattad på begagnatmarknaden: <strong>BMW i3</strong> går att hitta för under <strong>200 000 kr</strong>. Karossen är av kolfiber och aluminium, den svänger snävt i stan, och 120 Ah-batteriet ger <strong>308 km</strong> enligt WLTP och har hållit kapaciteten bra (CarUp).' },
        { icon: '💎', text: 'Underskattad på begagnatmarknaden: första <strong>Hyundai Ioniq Electric</strong> drar under <strong>1,1 kWh per mil</strong> vid normal körning och är snål även i sträng kyla. Batteriet på 28 kWh är litet, men går från 10 till 80 % på cirka <strong>24 minuter</strong> (CarUp).' },
        { icon: '💎', text: 'Underskattad på begagnatmarknaden: <strong>Kia e-Niro</strong> med 64 kWh går <strong>45,5 mil</strong> enligt WLTP och har <strong>451 liter</strong> bagage. Bilar som gått runt 12 000 mil finns för under 200 000 kr (CarUp).' },
        { icon: '🎒', text: 'Taklasten kostar räckvidd: ett taktält på <strong>Hyundai Ioniq 9</strong> ökade luftmotståndet så mycket att energiförbrukningen steg markant. Räkna med tätare laddstopp när takboxen eller tältet sitter uppe (Teknikens Värld).' },
        { icon: '🛠️', text: 'Bilen som byggström: <strong>BYD Shark</strong> kan leverera upp till <strong>6 kW</strong> via V2L – nog för att driva hantverkarens maskinpark direkt ur batteriet (Teknikens Värld / M3).' },
        { icon: '🏕️', text: '<strong>Volkswagen ID.Buzz</strong> har ett "god-natt-paket" med campingläge som håller kupéns temperatur i upp till <strong>48 timmar</strong>, plus V2L som låter högspänningsbatteriet driva externa prylar (Vi Bilägare).' },
        { icon: '🧭', text: 'Ett laddstopp räcker långt: <strong>Mercedes GLC</strong> klarar <strong>100 mil motorväg</strong> på ett enda stopp, och <strong>Citroën e-C5 Aircross</strong> har ett 97 kWh-batteri som ger över <strong>67 mils</strong> räckvidd med 565 liter bagage på köpet (Elbilen / CarUp).' },
        // Tredje omgången ur CarAdvice-insikterna (08-22), framplockade av fyndlistan
        // GET /api/admin/ev-fact-candidates. Fyndlistan poängsätter och filtrerar, men
        // formuleringen och brasklapparna nedan är handskrivna — insikterna är AI-extraherad
        // text, och en rad som gick rakt in oläst är precis det som fällde ett berömmande
        // mätvärde 2026-08-18 (Puma Gen-E).
        { icon: '📏', text: 'Uppmätt räckvidd kan slå den officiella: <strong>Audi Q6 e-tron</strong> nådde <strong>542 km</strong> på standardhjul i Edmunds räckviddstest – runt 12 % mer än den officiella EPA-siffran på 484 km – med en förbrukning kring 18 kWh/100 km (Auto Motor & Sport). EPA mäts hårdare än WLTP, så jämför inte den siffran rakt av med WLTP-talet i annonsen.', stapel: ['km', [['Uppmätt',542],['Officiell EPA',484]]] },
        { icon: '🪫', text: 'Låt inte elbilen stå oladdad för länge: en <strong>Tesla Model S</strong> som blev stående i <strong>sex månader</strong> fick ett urladdat 12-voltsbatteri och gick sedan varken att låsa upp, starta eller ladda (CarUp). Det lilla 12-voltssystemet är det som väcker högvoltsbatteriet – dör det hjälper det inte att det stora batteriet har ström kvar.' },
        // Euro 7 och batteripasset, tillagda 2026-08-18. TVÅ OLIKA förordningar som är lätta
        // att blanda ihop, och de får inte slås ihop i en rad:
        //   Euro 7 (EU 2024/1257) ställer kravet på batteriets HÄLSA — golvet nedan.
        //   Batteripasset kommer ur EU:s BATTERIFÖRORDNING (2023/1542), som gäller från
        //   18 februari 2027 och alltså är en helt annan rättsakt.
        // Skriv aldrig att batteripasset är en del av Euro 7. Det är passet som gör
        // uppgifterna läsbara på samma sätt oavsett märke, men det är Euro 7 som gör att
        // det finns ett garanterat golv att läsa av.
        //
        // De ligger MEDVETET i EN rad och inte i två: karusellen visar en slide i taget, så
        // delade upp hade läsaren sett golvet utan passet eller passet utan golvet — och
        // poängen är just att de två hakar i varandra.
        { icon: '⚖️', text: 'Batterihälsan blir mätbar och garanterad: <strong>Euro 7</strong> kräver att en ny elbil har minst <strong>80 %</strong> av batterikapaciteten kvar efter <strong>5 år eller 10 000 mil</strong> och <strong>72 %</strong> efter <strong>8 år eller 16 000 mil</strong> – nya typgodkännanden från <strong>29 november 2026</strong>, alla nyregistrerade från november 2027. Från <strong>18 februari 2027</strong> får varje ny elbil dessutom ett <strong>digitalt batteripass</strong> med samma uppgifter oavsett märke: kapacitet, kemi, ursprung och hälsa. Passet kommer ur EU:s batteriförordning, inte ur Euro 7 – men tillsammans gör de batterihälsa till något du kan läsa av i stället för att lita på (EU-förordning 2024/1257 respektive 2023/1542).', stapel: ['% minst kvar', [['Ny bil',100],['Efter 5 år',80],['Efter 8 år',72]]] },
        // Fjärde omgången ur CarAdvice-insikterna (2026-09-17), id 1509 och 1510 ur fyndlistan.
        //
        // BÅDA raderna bar en siffra som inte går ihop, och båda är strukna här. Skriv inte
        // tillbaka dem utan att först läsa Teknikens Världs egen text:
        //   id 1510 sa "cirka 40 minuter för en 40 % laddning". 40 % av 52,8 kWh är 21 kWh,
        //     alltså ~31 kW i snitt — omöjligt för en bil som enligt samma mening håller
        //     nästan 87 kW. Talet passar däremot 10–80 %, så AI:n har med all sannolikhet
        //     bytt ut intervallet. Laddkurvan och effekterna står kvar, minuterna är borta.
        //   id 1509 sa "verklig räckvidd cirka 43 mil" ur en körning som gick 110 km mellan
        //     67 % och 30 %. 37 procentenheter på 110 km ger 297 km på hela batteriet, alltså
        //     ~30 mil — och en VERKLIG räckvidd ÖVER den officiella (41,6 mil) vid 18 °C är
        //     orimlig i sig. Hela testsiffran är struken; raden bär i stället kapaciteterna.
        //
        // Det som står kvar är kontrollerat mot ev_spec i CarAdvice (ev-database, kurerad för
        // svenska marknaden): MG4 Urban Standard Range 41,9 kWh / 325 km / 82 kW och MG4 Urban
        // Comfort Long Range 52,8 kWh / 416 km / 87 kW. Insiktens "43 respektive 54 kWh" är
        // bruttotal, och 41,6 mil är exakt Comfort Long Range — alltså rätt bil, rätt siffror.
        // Att tabellen bär bilen med svenskt pris är dessutom beviset att den GÅR ATT KÖPA här.
        { icon: '⏱️', text: 'Toppeffekten säger mindre än kurvan: <strong>MG4 Urban</strong> laddar som mest <strong>87 kW</strong> (82 kW i den billigaste versionen) – blygsamt på pappret – men håller nästan full effekt ända upp till <strong>65–70 %</strong> batteri (Teknikens Värld). En bil som toppar högre men viker av redan vid 40 % kan mycket väl ta längre tid på samma laddstopp.' },
        { icon: '📏', text: '<strong>MG4 Urban</strong> säljs med två batterier: <strong>41,9 kWh</strong> som ger <strong>325 km</strong> WLTP och <strong>52,8 kWh</strong> som ger <strong>416 km</strong>. Det billigare alternativet kostar alltså runt <strong>nio mil</strong> räckvidd – och räkna med mindre än WLTP i verklig fart och kyla (Teknikens Värld; kapacitet och WLTP ur ev-database).', stapel: ['km', [['41,9 kWh',325],['52,8 kWh',416]]] },
      ];
      /*
       * Fyndraden. ERSATTE den handskrivna Audi e-tron-raden 2026-08-18 — samma sorts tips, men
       * uppdaterad varje vecka i stället för när någon råkar komma på det. Den gamla raden togs
       * bort för att slippa samma bil på två ställen med olika siffror; det som gick förlorat i
       * bytet var två varningar den automatiska raden inte bär, om 1,63 kWh/mil och om att
       * batterigarantin börjar ta slut på 2019-bilarna.
       *
       * Källorna skrivs ut BÅDA två, för de gör olika saker: Kvdbil står för nypriset (ett
       * historiskt faktum om årsmodell 2021) och Blocket för vad bilen kostar idag. Utan den
       * uppdelningen ser det ut som att en enda källa påstått hela siffran.
       */
      const dynamicVardeFacts = [];
      if (state.valueRetention && state.valueRetention.length > 0) {
        // Roterar en modell per vecka (2026-09-27): förut stod samma bil överst varje vecka,
        // och raden såg likadan ut i månader fast listan har tio modeller.
        const vecka = Math.floor(Date.now() / (7 * 24 * 3600 * 1000));
        const v = state.valueRetention[vecka % state.valueRetention.length];
        // Åldern räknas ur årsmodellen - "fem år" hårdkodat hade blivit fel från 2027.
        const ar = new Date().getFullYear() - (v.modelYear || 2021);
        dynamicVardeFacts.push({ icon: '📉', stapel: ['kr', [['Ny', v.newPriceKr], ['Median i dag', v.medianPriceKr]].concat(v.cheapestPriceKr ? [['Billigast i dag', v.cheapestPriceKr]] : [])], text:
          `Fyndläge på begagnad el: <strong>${v.model}</strong> har tappat <strong>${100 - v.retentionPct} %</strong> av nypriset på ${ar} år. Ny kostade den ${v.newPriceKr.toLocaleString('sv-SE')} kr — idag ligger medianen på <strong>${v.medianPriceKr.toLocaleString('sv-SE')} kr</strong>${v.cheapestPriceKr ? `, billigaste exemplaret på ${v.cheapestPriceKr.toLocaleString('sv-SE')} kr` : ''}. Räknat på ${v.adCount} annonser av årsmodell 2021 under 15 000 mil (${state.valueRetentionKalla}; medianpriset är vår egen mätning på Blocket).` });
      }

      /*
       * Laddpriset. Spridningen mellan nätverken är större än spridningen mellan bilar, och
       * det är den enda prissiffran vi själva äger och kan hålla aktuell — tabellen bor i
       * OperatorPriceService. Kvoten skrivs bara ut när den faktiskt räknats fram; att
       * påstå "mer än dubbelt" i löptext hade blivit fel dagen någon justerar en rad.
       */
      const dynamicPrisFacts = [];
      if (state.laddpriser && state.laddpriser.cheapest && state.laddpriser.priciest) {
        const p = state.laddpriser;
        const kr = (n) => n.toFixed(2).replace(".", ",");
        const per50 = Math.round((p.priciest.priceKr - p.cheapest.priceKr) * 50);
        const kvot = (p.priciest.priceKr / p.cheapest.priceKr).toFixed(1).replace(".", ",");
        dynamicPrisFacts.push({ icon: '💸', stapel: ['kr/kWh', [[p.cheapest.operator, p.cheapest.priceKr]].concat(p.avgNationalKr ? [['Snittet', p.avgNationalKr]] : [], [[p.priciest.operator, p.priciest.priceKr]])], text:
          `Var du laddar avgör priset mer än vilken bil du kör: billigast i vår operatörstabell är <strong>${p.cheapest.operator}</strong> på <strong>${kr(p.cheapest.priceKr)} kr/kWh</strong>, dyrast <strong>${p.priciest.operator}</strong> på <strong>${kr(p.priciest.priceKr)} kr/kWh</strong> — <strong>${kvot} gånger</strong> så mycket för exakt samma ström. På en påfyllning om 50 kWh skiljer det <strong>${per50} kr</strong>${p.avgNationalKr ? `, och snittet i tabellen ligger på ${kr(p.avgNationalKr)} kr/kWh` : ''}. (Våra egna riktpriser per nätverk.)` });
      }

      /*
       * Elområdena. Spotpriset för DEN HÄR timmen, och brasklappen är inte valfri: priset är
       * före energiskatt, nätavgift och moms, så den som jämför mot sin elräkning ser ett
       * helt annat tal. Raden uteblir när skillnaden är under ett öre — då finns ingen
       * historia att berätta, bara en siffra som avrundats fram.
       */
      const dynamicZonFacts = [];
      if (state.elzoner && state.elzoner.length >= 2) {
        const sorterade = state.elzoner.slice().sort((a, b) => a.spot - b.spot);
        const lag = sorterade[0], hog = sorterade[sorterade.length - 1];
        const ore = Math.round((hog.spot - lag.spot) * 100);
        if (ore >= 1) dynamicZonFacts.push({ icon: '🗺️', stapel: lag.spot > 0 ? ['öre/kWh', sorterade.map(z => [z.zone, Math.round(z.spot * 100)])] : null, text:
          `Samma kilowattimme kostar olika mycket beroende på var i landet du står: just nu <strong>${Math.round(lag.spot * 100)} öre/kWh</strong> i <strong>${lag.zone}</strong> mot <strong>${Math.round(hog.spot * 100)} öre</strong> i <strong>${hog.zone}</strong> — <strong>${ore} öre</strong> i skillnad på spotpriset för den här timmen. Lägg på energiskatt, nätavgift och moms innan du jämför med din egen elräkning (elprisetjustnu.se).` });
      }

      /*
       * Effekttaket, räknat på vår egen bildatabas. Den vanligaste missuppfattningen är att
       * en kraftigare stolpe laddar fortare oavsett bil — kalkylatorn i appen räknar redan
       * på det LÄGSTA av bilens och stolpens tak, och den här raden säger varför.
       *
       * Ingen siffra på hur mycket laddkurvan trappas ned: den mätningen har vi inte, och
       * ett påhittat tal i en faktakarusell är värre än en rad som utelämnar det.
       */
      const dynamicEffektFacts = [];
      const medDc = (state.cars || []).filter(c => c.maxDcKw > 0);
      if (medDc.length >= 10) {
        const snabba = medDc.filter(c => c.maxDcKw >= 150).length;
        const langsamma = medDc.filter(c => c.maxDcKw < 100).length;
        const topp = medDc.reduce((a, c) => (c.maxDcKw > a.maxDcKw ? c : a), medDc[0]);
        dynamicEffektFacts.push({ icon: '🔌', stapel: snabba && langsamma ? ['bilar', [['Minst 150 kW', snabba], ['100–149 kW', medDc.length - snabba - langsamma], ['Under 100 kW', langsamma]].filter(r => r[1] > 0)] : null, text:
          `Stolpens effekt är sällan taket — bilen är det: av <strong>${medDc.length}</strong> snabbladdande bilar i vår databas klarar <strong>${snabba}</strong> minst 150 kW, medan <strong>${langsamma}</strong> ligger under 100 kW. Högst upp: <strong>${topp.name}</strong> med <strong>${Math.round(topp.maxDcKw)} kW</strong>. Vid en 350 kW-laddare laddar en 100 kW-bil precis lika långsamt som vid en 100 kW-stolpe, och därför räknar laddtidskalkylatorn här på det lägsta av bilens och stolpens tak. Den börjar dessutom på 20→80 %: laddeffekten trappas ned mot fullt batteri, så de sista procenten är de dyraste i tid.` });
      }

      /*
       * Laddtipsen från nattrutinen. Texten är AI-formulerad ur skrapad motorpress och kommer som
       * REN TEXT: den escapas först, och först därefter blir **så här** till <strong>. Backenden
       * avvisar redan tips med en tagg, men den här raden är det som gör att en tagg ändå aldrig
       * kan köras - två lås, för att det är publik text från en maskin.
       */
      const dynamicLaddtips = (state.laddtips || []).map(t => ({
        icon: esc(t.ikon || '💡'),
        text: esc(t.text).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>') + ' (' + esc(t.kalla) + ')',
        datum: /^\d{4}-\d{2}-\d{2}$/.test(t.datum) ? t.datum : null,
        lank: /^https:\/\//.test(t.lank || '') ? t.lank : null,
        stapel: t.stapel && Array.isArray(t.stapel.rader) && t.stapel.rader.length > 1 && t.stapel.rader.every(r => r.varde > 0)
          ? [t.stapel.enhet, t.stapel.rader.map(r => [r.namn, r.varde])] : null
      }));

      /*
       * Begagnatmarknaden ur Carlas Elbilsindex. Rubriken är Carlas egen och escapas - den kommer
       * ur ett externt flöde. Antal och medianpris skrivs bara ut när de gick att läsa.
       */
      const dynamicCarlaFacts = [];
      if (state.carla && state.carla.manad && state.carla.rubrik) {
        const c = state.carla;
        const antal = c.antal ? `<strong>${c.antal.toLocaleString('sv-SE')}</strong> begagnade elbilar såldes i ${esc(c.manad)}` : `Begagnade elbilar i ${esc(c.manad)}`;
        const median = c.medianprisKr ? `, medianpriset låg på <strong>${c.medianprisKr.toLocaleString('sv-SE')} kr</strong>` : '';
        dynamicCarlaFacts.push({ icon: '🚙', text: `${antal}${median} — ${esc(c.rubrik)} (Carlas Elbilsindex).` });
      }

      const dynamicRankFacts = [];
      if (state.evSalesRank && state.evSalesRank.length > 0) {
        const top = state.evSalesRank[0];
        const second = state.evSalesRank[1];
        const period = top.periodLabel ? ' ' + top.periodLabel : '';
        const rankText =
          `${top.model} var Sveriges mest sålda elbil${period} med <strong>${top.units.toLocaleString('sv-SE')}</strong> nyregistreringar` +
          (second ? `, före ${second.model} (${second.units.toLocaleString('sv-SE')})` : '') +
          ' (Mobility Sweden).';
        dynamicRankFacts.push({ icon: '🔋', text: rankText, stapel: second ? ['nya bilar', [[top.model, top.units], [second.model, second.units]]] : null });
      }
      const facts = [
        // Fyndraden tidigt: den är det mest köpvärda tipset i hela kortleken, och den är
        // dessutom färsk varje vecka till skillnad från de statiska.
        ...dynamicVardeFacts,
        ...dynamicPrisFacts,
        ...dynamicRankFacts,
        ...dynamicCarlaFacts,
        ...dynamicZonFacts,
        ...dynamicEffektFacts,
        // Nattrutinens tips före de handskrivna: de är nyare, och de gamla ligger kvar under.
        ...dynamicLaddtips,
        ...staticFacts
      ];

      // Källan står sist inom parentes i varje tips. På kortet hör den hemma i foten.
      const dela = function (f) {
        const m = f.text.match(/^([\s\S]*?)\s*\(([^()<>]{2,90})\)\.?\s*$/);
        return m ? { text: m[1], kalla: m[2] } : { text: f.text, kalla: '' };
      };
      // Tipsets första uppmätta tal blir kortets blickfång. Utan enhet är ett tal bara ett tal.
      const tal = function (text) {
        const m = text.match(/<strong>((?:över |upp till |bara |drygt |cirka )?\d[\d\s\u00a0.,–-]*(?:%|kWh\/100 km|kr\/kWh|kWh|kW|km|mils?|kr|öre(?:\/kWh)?|minuters?|timmar|gånger)?)<\/strong>(\s*(?:%|kWh|kW|km|mil|kr|minuter)(?![\p{L}]))?/u);
        return m && /[%a-zö]$/i.test(m[1] + (m[2] || '')) ? m[1] + (m[2] || '') : '';
      };

      const nu = new Date();
      const idag = nu.getFullYear() + '-' + String(nu.getMonth() + 1).padStart(2, '0') + '-' + String(nu.getDate()).padStart(2, '0');
      const dagNr = Math.floor(Date.UTC(nu.getFullYear(), nu.getMonth(), nu.getDate()) / 86400000);
      // De fasta tipsen turas om: listan är lika lång hela dagen, medan de hämtade kommer in ett efter
      // ett när sidan laddas och hade bytt ut dagens tips mitt framför läsaren.
      const nytt = facts.findIndex(f => f.datum === idag);
      // Med vald bil står AI-faktat på laddsidan för bilen, och dagens tips är dagens tips igen.
      const bil = evBil(), bilFakta = bil ? funFact : null;
      if (bil) funFact = null;
      const dagens = funFact ? { icon: '💡', text: funFact }
        : facts.splice(nytt >= 0 ? nytt : facts.indexOf(staticFacts[dagNr % staticFacts.length]), 1)[0];
      // Den senaste veckans tips före de andra, så att det nya syns utan att man rullar.
      const farskt = f => !!f.datum && (new Date(idag) - new Date(f.datum)) / 86400000 < 7;
      const dagensEtikett = funFact ? 'AI-tips om bilen' : nytt >= 0 ? 'Nytt tips i dag' : 'Dagens tips';

      const EV_AMNEN = evAmnen(), TON = {};
      EV_AMNEN.forEach(function (a) { TON[a.namn] = a.ton; });
      const kort = function (f, forst, extra) {
        const d = dela(f), grupp = evAmne(f.text, 'tips'), siffra = tal(f.text);
        const lang = !forst && !f.lank && d.text.replace(/<[^>]*>/g, '').length > 130;
        const inne = '<span class="ev-vid-kort"><span class="ev-nyh-topp"><span class="ev-nyh-ikon" aria-hidden="true">' + f.icon + '</span>'
          + '<span class="ev-nyh-amne">' + (forst ? dagensEtikett : 'Tips') + '</span>'
          + (farskt(f) && !forst ? '<span class="ev-nyh-ny">Nytt</span>' : '') + '</span>'
          + '<span class="ev-vid-info">' + (siffra ? '<span class="ev-tips-tal">' + siffra + '</span>' : '')
          + '<span class="ev-tips-text">' + d.text + '</span>'
          + (f.stapel ? evDiagram(f.stapel[1], f.stapel[0]) : evBegrepp(f.text, grupp))
          + '<span class="ev-vid-meta"><span>' + d.kalla + (f.datum ? (d.kalla ? ' · ' : '') + evNar(f.datum) : '') + '</span>'
          + (lang ? '<span class="ev-tips-mer" aria-hidden="true"></span>'
            : f.lank ? '<span class="ev-tips-lank">' + (/^https:\/\/www\.youtube\.com\//.test(f.lank) ? 'Se videon' : 'Läs hos källan') + '</span>' : '') + '</span></span></span>';
        const bas = ' data-kanal="' + esc(grupp) + '" style="--ton:' + (forst ? '#fbbf24' : TON[grupp]) + '"' + (extra || '');
        const klass = 'ev-vid ev-tips' + (forst ? ' ev-hel ev-tips-dagens' : '');
        // Ett tips med länk är en länk: då behövs ingen knapp i knappen, och texten står oklippt.
        if (f.lank) return '<a class="' + klass + '" href="' + esc(f.lank) + '" target="_blank" rel="noopener"' + bas + '>' + inne + '</a>';
        return lang ? '<button type="button" class="ev-vid ev-tips" aria-expanded="false"' + bas + '>' + inne + '</button>'
          : '<div class="' + klass + '"' + bas + '>' + inne + '</div>';
      };
      const press = (state.elbilsnyheter || []).filter(n => /^https:\/\//.test(n.lank));
      const GUIDER = { 'Laddning': [buildTankaLadda], 'Vardag med elbil': [buildVideoguide] };
      const ALLT = ' data-lage="allt"', AMNE = ' data-lage="amne"';
      const rubrik = (a, text, extra, knapp) => '<div class="ev-vid ev-hel ev-hubb-rubrik" data-kanal="' + esc(a.namn) + '" style="--ton:' + a.ton + '"' + extra + '>'
        + '<strong>' + text + '</strong>' + (knapp || '') + '</div>';
      const antal = {};
      const block = EV_AMNEN.map(function (a) {
        const hit = (lista, text, typ) => lista.filter(x => evAmne(text(x), typ) === a.namn);
        const tips = hit(facts, f => f.text, 'tips').sort((x, y) => farskt(y) - farskt(x));
        const nyheter = hit(press, n => n.rubrik, 'nyhet'), videor = hit(evVideor(), v => v.titel, 'video');
        const guider = GUIDER[a.namn] || [];
        antal[a.namn] = guider.length + tips.length + nyheter.length + videor.length + (a.namn === 'Pris & bransch' ? 1 : 0)
          + (a.namn === 'Laddning' && !bil ? 1 : 0) + (evAmne(dagens.text, 'tips') === a.namn ? 1 : 0);
        // Smakprovet: det första av varje sort. Det visas i båda lägena, resten bara när ämnet är valt.
        const i = n => ({ grupp: a.namn, ton: a.ton, extra: n ? AMNE : '' });
        const del = (namn, lista, ett) => lista.length
          ? rubrik(a, namn + ' <span>' + lista.length + '</span>', AMNE) + lista.map(ett).join('') : '';
        return rubrik(a, a.ikon + ' ' + esc(a.namn), ALLT, '<button type="button" data-hubb="' + esc(a.namn) + '">Visa alla ' + antal[a.namn] + '</button>')
          + guider.map(g => g().replace(' style="', AMNE + ' style="')).join('')
          + del('Tips', tips, (f, n) => kort(f, false, i(n).extra))
          + del('Nyheter', nyheter, (x, n) => evNyhetskort(x, i(n)))
          + del('Videor', videor, (v, n) => evVideokort(v, i(n)));
      });
      const summa = Object.values(antal).reduce((x, y) => x + y, 0);
      const nod = (namn, ikon, etikett, n, ton, klass) => '<button type="button" class="ev-nod' + klass + '" data-vid-kanal="' + esc(namn)
        + '" aria-pressed="' + !namn + '" style="--ton:' + ton + '"><i aria-hidden="true">' + ikon + '</i><strong>' + esc(etikett) + '</strong><span>' + n + '</span></button>';
      // Två solsystem (2026-12-20): det som räknas på den egna bilen, och det allmänna.
      const flik = (kanal, ikon, text, under) => '<button type="button" data-hubb="' + kanal + '" aria-pressed="false"><i aria-hidden="true">' + ikon + '</i><span><strong>' + text + '</strong><small>' + under + '</small></span></button>';
      const utanBil = v => '<div class="ev-lad" data-verktyg="' + v + '" hidden><div class="ev-lad-huvud"><strong>Välj en elbil överst på sidan</strong><span>Då räknas det här på just den bilen.</span></div></div>';
      funfactHtml += '<div class="ev-vid-vagg" id="ev-tipsvagg">'
        + '<div class="ev-system" role="group" aria-label="Välj vad menyn visar">'
        + flik('Min elbil', '🚘', 'Vald elbil', bil ? esc(bil.name) : 'Välj bil överst på sidan')
        + flik('', '🌍', 'Allmänt om elbil', summa + ' tips, nyheter och videor') + '</div>'
        + '<div class="ev-karta" role="group" aria-label="Ämnen"><canvas aria-hidden="true"></canvas>'
        + nod('Min elbil', '🚘', 'Vald elbil', bil ? esc(bil.name) : 'ingen bil vald', '#4ade80', ' ev-nod-mitt ev-nod-min')
        + nod('Min laddning', '⚡', 'Laddning', '<em id="ev-nod-laddning">hemma och ute</em>', '#22c55e', ' ev-nod-min')
        + nod('Elpriset', '💡', 'Elpriset', '<em id="ev-nod-elpris">i din elzon</em>', '#facc15', ' ev-nod-min')
        + nod('Min räckvidd', '🔋', 'Räckvidd & batteri', '<em id="ev-nod-rackvidd">så långt kommer du</em>', '#38bdf8', ' ev-nod-min')
        + nod('Planera rutt', '🗺️', 'Planera rutt', 'med laddstopp', '#60a5fa', ' ev-nod-min')
        + nod('Resekostnad', '⚖️', 'Resa & årskostnad', 'el mot bensin', '#fb923c', ' ev-nod-min')
        + nod('', '🌍', 'Allt om elbil', summa, '#fbbf24', ' ev-nod-mitt')
        + EV_AMNEN.map(a => nod(a.namn, a.ikon, a.namn, antal[a.namn], a.ton, '')).join('') + '</div>'
        + (bil ? buildMinElbil(bil, bilFakta, facts, press) + buildLaddning(bil) + buildRackvidd(bil) : ['Min elbil', 'Min laddning', 'Min räckvidd'].map(utanBil).join('')) + buildResekostnad(bil)
        + '<div class="ev-elpris-remsa" id="ev-elpris-remsa" data-verktyg="Elpriset" hidden></div><div id="ev-rutt-plats" data-verktyg="Planera rutt" hidden></div>'
        + '<div class="ev-vid-scen" tabindex="0" role="region" aria-label="Allt om det valda ämnet"><div class="ev-vid-grid">'
        + (((state.basta || {}).bilar || []).length ? rubrik({ namn: '', ton: '#fbbf24' }, '🏆 Bästa elbilarna just nu', ALLT, '<button type="button" data-flik-till="basta">Se listan</button>') : '')
        + kort(dagens, true) + '<div class="ev-vid ev-hel ev-byta-kort" data-kanal="Pris &amp; bransch" style="--ton:#fbbf24">' + buildByta() + '</div>' + (bil ? '' : buildKwGuide()) + block.join('') + '</div></div></div>';
    }
    return funfactHtml;
  }


  function setOutput(html) {
    // Ruttplaneraren är samma element hela tiden: den tas ut före omritningen och sätts tillbaka
    // efteråt, så att det man skrivit och rutten man fått står kvar.
    const rutt = evRuttpanel(), skriver = rutt.contains(document.activeElement) ? document.activeElement : null;
    rutt.remove();
    document.getElementById("ev-output").innerHTML = html;
    const ruttPlats = document.getElementById('ev-rutt-plats');
    if (ruttPlats) ruttPlats.appendChild(rutt);

    if (document.getElementById('ev-calc-card')) evCalcUpdate(); else if (ruttPlats) evElprisRemsa();

    // Flikbytet i karusellavdelningen. Lyssnaren sitter på fliklisten och inte på varje knapp:
    // hela utdatan byggs om vid varje sortering och filtrering, och lyssnare per knapp hade
    // behövt sättas om lika ofta. Panelerna göms med `hidden` — karusellerna fortsätter räkna
    // i bakgrunden, så den man kommer tillbaka till står där man lämnade den.
    const flikList = document.querySelector('.ev-flikar');
    if (flikList) {
      flikList.addEventListener('click', function (e) {
        const knapp = e.target.closest('.ev-flik');
        if (!knapp) return;
        const vald = state.flik = knapp.dataset.flik;
        flikList.querySelectorAll('.ev-flik').forEach(function (k) {
          const aktiv = k.dataset.flik === vald;
          k.classList.toggle('ev-flik-aktiv', aktiv);
          k.setAttribute('aria-selected', aktiv ? 'true' : 'false');
        });
        document.querySelectorAll('[data-flikpanel]').forEach(function (p) {
          p.hidden = p.dataset.flikpanel !== vald;
        });
        // Panelen var dold och kunde inte scrollas; nu när den syns hoppar tabellen till bilen.
        if (vald === 'tabeller') setTimeout(function () { evScrollaTillValdBil(document); }, 30);
      });
      const forra = state.flik && flikList.querySelector('[data-flik="' + state.flik + '"]');
      if (forra && !forra.classList.contains('ev-flik-aktiv')) forra.click();
    }

    function evFadeSlide(slides, dots, next, total) {
      const prev = slides[next._prev !== undefined ? next._prev : -1];
      slides.forEach((s, i) => {
        if (i === next._idx) {
          s.style.display = 'flex';
          s.classList.remove('ev-slide-leaving');
          s.classList.add('ev-slide-entering');
          setTimeout(() => s.classList.remove('ev-slide-entering'), 550);
        } else if (s === prev) {
          s.classList.add('ev-slide-leaving');
          setTimeout(() => { s.style.display = 'none'; s.classList.remove('ev-slide-leaving'); }, 360);
        } else {
          s.style.display = 'none';
        }
      });
      dots.forEach((d, i) => d.classList.toggle('ev-fact-dot-active', i === next._idx));
    }

    /**
     * Karusellmotorn för faktatabellerna. Tipsen och nyheterna använde den fram till 2026-12-19.
     *
     * Skrevs ihop 2026-08-18 när paus/spela skulle in på båda. Två nästan identiska kopior
     * hade betytt två ställen att glömma vid nästa ändring — och det var precis så den
     * första versionen fick prickar på båda korten men pilar bara på det ena.
     *
     * @param cardId   kortets id
     * @param slideSel slidernas CSS-klass
     * @param onShow   valfritt, körs efter varje slidebyte (tabellkortet scrollar fram raden)
     */
    function evInitCarousel(cardId, slideSel, onShow) {
      const card = document.getElementById(cardId);
      if (!card) return;

      const slides = Array.from(card.querySelectorAll(slideSel));
      const dots   = Array.from(card.querySelectorAll('.ev-fact-dot'));
      const wrap   = card.querySelector('[data-slides]');
      const bar    = card.querySelector('.ev-fact-progress-bar');
      const btn    = card.querySelector('[data-carousel-play]');
      const total  = slides.length;
      if (!total) return;

      let current = 0, timer = null, paused = false;

      /**
       * Låser höjden till den HÖGSTA sliden.
       *
       * Utan den hoppade kortet i storlek vid varje byte: faktatexterna är olika långa
       * (Euro 7-raden är ett helt stycke, IONITY-raden en mening) och en slide som
       * lämnar är position:absolute, så behållaren hann kollapsa mitt i övergången.
       * Mäts dolt — visibility:hidden i stället för display:none, annars är höjden 0.
       */
      function equalizeHeight() {
        if (!wrap) return;
        let max = 0;
        slides.forEach(s => {
          const d = s.style.display;
          s.style.visibility = 'hidden';
          s.style.display = 'flex';
          max = Math.max(max, s.offsetHeight);
          s.style.display = d;
          s.style.visibility = '';
        });
        if (max) wrap.style.minHeight = max + 'px';
      }

      /** Startar om förloppslinjen. Reflow-raden krävs för att animationen ska tas om. */
      function restartBar() {
        if (!bar) return;
        bar.classList.remove('ev-run');
        void bar.offsetWidth;
        bar.classList.add('ev-run');
        bar.style.animationPlayState = paused ? 'paused' : 'running';
      }

      function showSlide(n) {
        const prev = current;
        current = (n + total) % total;
        slides[current]._idx = current; slides[current]._prev = prev;
        evFadeSlide(slides, dots, slides[current], total);
        restartBar();
        if (onShow) onShow(slides[current]);
      }

      function startAuto() {
        clearInterval(timer);
        // Pausat läge överlever navigering: den som pausat för att läsa en tabell vill
        // kunna bläddra vidare för hand utan att rotationen smyger igång igen.
        if (paused) return;
        timer = setInterval(() => showSlide(current + 1), 9000);
      }

      function setPaused(p) {
        paused = p;
        clearInterval(timer);
        if (bar) bar.style.animationPlayState = p ? 'paused' : 'running';
        if (btn) {
          btn.setAttribute('aria-pressed', p ? 'true' : 'false');
          btn.title = p ? 'Fortsätt karusellen' : 'Pausa karusellen';
          const icon = btn.querySelector('.ev-fact-play-icon');
          const label = btn.querySelector('[data-carousel-play-label]');
          if (icon) icon.textContent = p ? '▶' : '⏸';
          if (label) label.textContent = p ? 'Spela' : 'Paus';
        }
        if (!p) { restartBar(); startAuto(); }
      }

      card.querySelector('[data-carousel-prev]')?.addEventListener('click', () => { showSlide(current - 1); startAuto(); });
      card.querySelector('[data-carousel-next]')?.addEventListener('click', () => { showSlide(current + 1); startAuto(); });
      dots.forEach((d, i) => d.addEventListener('click', () => { showSlide(i); startAuto(); }));
      btn?.addEventListener('click', () => setPaused(!paused));
      // Den som bläddrar i listan läser den. Då ska kortet inte byta tabell.
      slides.forEach(s => s.querySelectorAll('.ev-rl,.ev-jb').forEach(del =>
        ['wheel', 'pointerdown', 'keydown'].forEach(h =>
          del.addEventListener(h, () => { if (!paused) setPaused(true); }, { passive: true }))));

      equalizeHeight();
      // Höjden är mätt i pixlar och måste räknas om när radbrytningarna ändras.
      let rz;
      window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(equalizeHeight, 150); });

      restartBar();
      startAuto();
    }

    document.querySelectorAll('.ev-vid-vagg').forEach(evInitVagg);
    if (skriver) skriver.focus({ preventScroll: true });
    document.querySelectorAll('#ev-fact-carousel .ev-fact-slide').forEach(evInitTopplista);

    // Varje gång en tabell visas — nytt blad i karusellen, eller fliken "Jämför bilarna"
    // öppnas — scrollas den så att den valda bilens rad står mitt i rutan.
    evInitCarousel('ev-fact-carousel', '.ev-fact-slide', (activeSlide) => {
      setTimeout(() => evScrollaTillValdBil(activeSlide), 60);
    });
    setTimeout(() => evScrollaTillValdBil(document), 60);
  }

  /**
   * Filtret och djupet i en vägg (videorna, nyheterna och tipsen). Rader nära över- och underkanten viker sig bakåt och
   * ytterkolumnerna vinklas inåt, som en böjd vägg. Mitten är plan, så att det man läser är rakt.
   *
   * Måtten tas ur offsetTop/offsetLeft (getBoundingClientRect räknar med lutningen) och läses en
   * gång, när storleken eller filtret ändras. Lästes de vid varje rullning tvingade varje kort
   * fram en ny stilberäkning för alla de andra. Bara korten i och strax utanför rutan lutas.
   */
  function evInitVagg(vagg) {
    const scen = vagg.querySelector('.ev-vid-scen');
    const grid = vagg.querySelector('.ev-vid-grid');
    const kort = Array.from(vagg.querySelectorAll('.ev-vid'));
    const lugnt = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let vantar = false, matt = null, halva = 0, rullslut;
    // Sidan ritas om varje gång en källa svarat. Korten flyger bara in första gången, när man byter
    // ämne och när man rullar fram nya.
    const flugit = state.vaggFlugit = state.vaggFlugit || {};
    let flyg = !flugit[vagg.id];

    function mat() {
      halva = scen.clientHeight / 2;
      const b = grid.clientWidth / 2;
      if (!halva || !b) { matt = null; return; }   // dold flik: ResizeObserver mäter när den öppnas
      // "Läs mer" bara där texten faktiskt är klippt. Allt läses innan något skrivs.
      const klippta = kort.filter(k => !k.hidden && k.getAttribute('aria-expanded') === 'false').map(function (k) {
        const t = k.querySelector('.ev-tips-text');
        return { k: k, hel: t.scrollHeight <= t.clientHeight + 1 };
      });
      klippta.forEach(function (x) { x.k.classList.toggle('ev-tips-helt', x.hel); });
      const topp = grid.offsetTop;
      matt = kort.filter(k => !k.hidden).map(function (k) {
        const x = Math.max(-1, Math.min(1, (k.offsetLeft + k.offsetWidth / 2 - b) / b));
        return { k: k, mitt: topp + k.offsetTop + k.offsetHeight / 2, hojd: k.offsetHeight,
                 ry: ' rotateY(' + (-11 * x).toFixed(1) + 'deg)', satt: '' };
      });
    }
    function luta() {
      vantar = false;
      if (lugnt) return;
      if (!matt) mat();
      if (!matt) return;
      const centrum = scen.scrollTop + halva;
      let nya = 0;
      matt.forEach(function (m) {
        const avstand = m.mitt - centrum, syns = Math.abs(avstand) < halva + m.hojd / 2;
        if (syns !== m.syns) {
          m.syns = syns;
          m.k.classList.toggle('ev-svajar', syns);
          if (syns && !m.k.classList.contains('ev-inne')) {
            m.k.classList.add('ev-inne');
            if (flyg) { m.k.style.setProperty('--vanta', Math.min(nya++, 9) * 55 + 'ms'); m.k.classList.add('ev-flyger'); }
          }
        }
        if (Math.abs(avstand) > halva + m.hojd) return;
        const y = Math.max(-1.15, Math.min(1.15, avstand / halva));
        const t = 'perspective(900px) translateZ(' + (-115 * y * y * y * y).toFixed(0) + 'px) rotateX('
          + (-32 * y * y * y).toFixed(1) + 'deg)' + m.ry;
        if (t !== m.satt) { m.k.style.transform = t; m.satt = t; }
      });
      flyg = flugit[vagg.id] = true;
    }
    function bestall() { if (!vantar) { vantar = true; requestAnimationFrame(luta); } }
    function matOm() { matt = null; bestall(); }

    scen.addEventListener('scroll', function () {
      // Hovringen vilar medan man rullar, annars tänds och släcks varje kort som far förbi pekaren.
      if (!rullslut) scen.classList.add('ev-vid-rullar');
      clearTimeout(rullslut);
      rullslut = setTimeout(function () { rullslut = 0; scen.classList.remove('ev-vid-rullar'); }, 110);
      bestall();
    }, { passive: true });
    if (window.ResizeObserver) { const ro = new ResizeObserver(matOm); ro.observe(scen); ro.observe(grid); }
    else window.addEventListener('resize', matOm);

    // Kortet under pekaren lutar mot den, och ljuset följer med. Breda kort lutar mindre.
    if (!lugnt && window.matchMedia && matchMedia('(hover:hover)').matches) {
      grid.addEventListener('pointermove', function (e) {
        const k = e.target.closest('.ev-vid');
        if (!k) return;
        const r = k.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, grad = 26 * Math.min(1, 240 / r.width);
        k.style.setProperty('--ly', ((x - 0.5) * grad).toFixed(1) + 'deg');
        k.style.setProperty('--lx', ((0.5 - y) * grad).toFixed(1) + 'deg');
        k.style.setProperty('--gx', (x * 100).toFixed(0) + '%');
        k.style.setProperty('--gy', (y * 100).toFixed(0) + '%');
      });
    }

    const val = Array.from(vagg.querySelectorAll('[data-vid-kanal]'));
    const verktyg = Array.from(vagg.querySelectorAll('[data-verktyg]'));
    val.forEach(function (knapp) {
      knapp.addEventListener('click', function () {
        const kanal = knapp.dataset.vidKanal;
        visa(kanal);
        if (karta) { state.hubbAmne = kanal; karta(kanal); evVerktygByts(kanal); }
        scen.scrollTop = 0;
        matOm();
        // Det man valt ska synas: ligger det nedanför skärmen rullas kartan upp.
        const del = karta && (verktyg.find(v => !v.hidden) || scen);
        if (del && del.getBoundingClientRect().top > innerHeight * 0.6)
          scrollBy({ top: kartEl.getBoundingClientRect().top - 90, behavior: lugnt ? 'auto' : 'smooth' });
      });
    });
    function visa(kanal) {
      kort.forEach(k => k.classList.remove('ev-inne', 'ev-flyger'));
      val.forEach(v => v.setAttribute('aria-pressed', String(v.dataset.vidKanal === kanal)));
      kort.forEach(k => {
        k.hidden = kanal ? k.dataset.kanal !== kanal || k.dataset.lage === 'allt' : k.dataset.lage === 'amne';
      });
      verktyg.forEach(v => { v.hidden = v.dataset.verktyg !== kanal; });
      scen.hidden = verktyg.length > 0 && kort.every(k => k.hidden);
    }
    // Bästa elbilarna: välj bilen i appens väljare, precis som om man gjort det för hand.
    grid.addEventListener('click', function (e) {
      const val = e.target.closest('[data-valj-bil]');
      const sel = document.getElementById('ev-car-select');
      if (!val || !sel) return;
      sel.value = val.dataset.valjBil;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const spec = document.getElementById('ev-specs');
      (spec && spec.offsetHeight ? spec : sel.parentElement).scrollIntoView({ behavior: lugnt ? 'auto' : 'smooth', block: 'center' });
    });
    // Ämneskartan. Valet överlever att sidan ritas om när nästa källa svarar.
    const kartEl = vagg.querySelector('.ev-karta');
    const karta = kartEl && evInitKarta(kartEl, lugnt);
    if (karta) {
      // Den som valt bil men inget i kartan får sin egen bil först.
      const forval = state.hubbAmne == null && evBil() ? 'Min elbil' : state.hubbAmne;
      const valt = val.some(v => v.dataset.vidKanal === forval) ? forval : '';
      visa(valt);
      karta(valt, true);
      evVerktygByts(valt);
      vagg.addEventListener('click', function (e) {
        const flik = e.target.closest('[data-flik-till]');
        if (flik) vagg.closest('.ev-carousel-area').querySelector('[data-flik="' + flik.dataset.flikTill + '"]').click();
        const alla = e.target.closest('[data-hubb]');
        if (alla) val.find(v => v.dataset.vidKanal === alla.dataset.hubb).click();
      });
    }
    // Tipsen är klippta tills man klickar. Rutnätet ändrar höjd då, och ResizeObserver mäter om.
    grid.addEventListener('click', function (e) {
      const tips = e.target.closest('.ev-vid[aria-expanded]');
      if (!tips || tips.classList.contains('ev-tips-helt')) return;
      tips.setAttribute('aria-expanded', String(tips.getAttribute('aria-expanded') !== 'true'));
      matOm();
    });
    bestall();
  }

  // ── Rymden bakom ämneskartan (2026-12-26) ─────────────────────────────────
  //
  // Allt räknas fram här: inga bilder hämtas och inget bibliotek används, och eftersom duken är
  // vanlig 2D fungerar den även utan WebGL. Det dyra (nebulosan, planeternas ytor, koronan) görs en
  // gång och sparas i evRymd, för sidan ritas om varje gång en datakälla svarar. evRymd och måtten står
  // överst i filen, för sidan ritas första gången innan skriptet kommit hit.

  /** Slump med frö: samma stjärnhimmel varje gång, även när sidan ritas om. */
  function evSlump(fro) { return function () { fro = fro * 16807 % 2147483647; return fro / 2147483647; }; }

  function evDuk(b, h) { const d = document.createElement('canvas'); d.width = b; d.height = h; return d; }

  function evBrustabell() {
    if (evRymd.brus) return evRymd.brus;
    const slump = evSlump(4711), varde = new Float32Array(256), ordning = new Uint8Array(256);
    for (let i = 0; i < 256; i++) { varde[i] = slump(); ordning[i] = i; }
    for (let i = 255; i > 0; i--) { const j = slump() * (i + 1) | 0, t = ordning[i]; ordning[i] = ordning[j]; ordning[j] = t; }
    return evRymd.brus = { varde: varde, ordning: ordning };
  }

  /** Mjukt brus i tre led, 0–1. Fler oktaver ger finare detaljer. */
  function evBrus(x, y, z, oktaver) {
    const tabell = evBrustabell(), v = tabell.varde, o = tabell.ordning;
    let summa = 0, styrka = 0.5, totalt = 0;
    for (let n = 0; n < oktaver; n++) {
      const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
      let fx = x - xi, fy = y - yi, fz = z - zi;
      fx *= fx * (3 - 2 * fx); fy *= fy * (3 - 2 * fy); fz *= fz * (3 - 2 * fz);
      const a = o[xi & 255], b = o[(xi + 1) & 255];
      const aa = o[(a + yi) & 255], ab = o[(a + yi + 1) & 255], ba = o[(b + yi) & 255], bb = o[(b + yi + 1) & 255];
      const rad = function (p, q) { const s = v[(p + zi) & 255], t = v[(q + zi) & 255]; return s + (t - s) * fx; };
      const rad2 = function (p, q) { const s = v[(p + zi + 1) & 255], t = v[(q + zi + 1) & 255]; return s + (t - s) * fx; };
      const n0 = rad(aa, ba), n1 = rad(ab, bb), f0 = rad2(aa, ba), f1 = rad2(ab, bb);
      const nara = n0 + (n1 - n0) * fy, bort = f0 + (f1 - f0) * fy;
      summa += (nara + (bort - nara) * fz) * styrka; totalt += styrka;
      styrka *= 0.5; x = x * 2.03 + 7.1; y = y * 2.03 + 3.7; z = z * 2.03 + 5.3;
    }
    return summa / totalt;
  }

  /** "#22c55e" till [34, 197, 94]. */
  function evRgb(hex) { const n = parseInt(hex.trim().slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }

  /** Nebulosan med Vintergatans band, ritad liten och uppförstorad. Kanterna är mörka så att blicken hamnar i mitten. */
  function evDis(min) {
    if (evRymd.dis[min]) return evRymd.dis[min];
    const B = 224, H = 136, d = evDuk(B, H), g = d.getContext('2d'), bild = g.createImageData(B, H), p = bild.data;
    // Två gasmoln och ett stoftband: violett och blått i det allmänna systemet, grönt och blått i den valda bilens.
    const a = min ? [16, 150, 118] : [142, 66, 214], b = min ? [30, 120, 205] : [24, 118, 214], c = min ? [150, 210, 190] : [236, 120, 170];
    for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < B; x++, i += 4) {
      const u = x / H, v = y / H;
      const vrid = evBrus(u * 2.1, v * 2.1, 3, 3) - 0.5, vrid2 = evBrus(u * 2.1, v * 2.1, 19, 3) - 0.5;
      const moln = evBrus(u * 2.6 + vrid * 2.4, v * 2.6 + vrid2 * 2.4, min ? 41 : 8, 5);
      const band = (v - 0.98 + u * 0.56 + vrid * 0.42) / 0.3, vinter = Math.exp(-band * band);
      const stoft = evBrus(u * 5 + vrid, v * 5, 27, 4);
      const tat = Math.max(0, moln - 0.36) * 1.75 * (0.42 + vinter * 0.95), ljus = vinter * Math.max(0, moln - 0.3) * Math.max(0, 1.25 - stoft * 1.6);
      const andel = Math.min(1, Math.max(0, u * 0.62 + vrid * 1.5)), kx = x / B * 2 - 1, ky = v * 2 - 1;
      const kant = 1 - Math.min(0.72, Math.pow(kx * kx * 0.62 + ky * ky * 0.5, 1.5));
      for (let k = 0; k < 3; k++)
        p[i + k] = ([4, 6, 18][k] + (a[k] + (b[k] - a[k]) * andel) * tat * 0.86 + c[k] * ljus * 0.62) * kant;
      p[i + 3] = 255;
    }
    g.putImageData(bild, 0, 0);
    return evRymd.dis[min] = d;
  }

  /** Runt sken i en färg, att lägga ovanpå med 'lighter'. */
  function evSken(ton) {
    if (evRymd.sken[ton]) return evRymd.sken[ton];
    const d = evDuk(128, 128), g = d.getContext('2d'), f = g.createRadialGradient(64, 64, 0, 64, 64, 64), t = evRgb(ton).join(',');
    [[0, 0.95], [0.18, 0.62], [0.4, 0.24], [0.7, 0.06], [1, 0]].forEach(function (s) { f.addColorStop(s[0], 'rgba(' + t + ',' + s[1] + ')'); });
    g.fillStyle = f; g.fillRect(0, 0, 128, 128);
    return evRymd.sken[ton] = d;
  }

  /** Solens korona: mjuka strålar som tunnas ut. Två likadana lager som vrids åt var sitt håll ger flimret. */
  function evKorona() {
    if (evRymd.korona) return evRymd.korona;
    const N = 176, d = evDuk(N, N), g = d.getContext('2d'), bild = g.createImageData(N, N), p = bild.data;
    for (let y = 0, i = 0; y < N; y++) for (let x = 0; x < N; x++, i += 4) {
      const dx = (x + 0.5) / N * 2 - 1, dy = (y + 0.5) / N * 2 - 1, r = Math.hypot(dx, dy);
      if (r >= 1) continue;
      const stral = evBrus(dx / r * 3.4 + 9, dy / r * 3.4 + 9, r * 1.3, 4);
      p[i] = 255; p[i + 1] = 214 - r * 90; p[i + 2] = 120 - r * 90;
      p[i + 3] = 255 * Math.pow(1 - r, 1.7) * Math.min(1, Math.max(0, stral - 0.3) * 2.5);
    }
    g.putImageData(bild, 0, 0);
    return evRymd.korona = d;
  }

  /**
   * Ytan på en planet, utbredd som en världskarta. Tre sorter: gasjätte med band, hav med land och
   * moln, och berg med kratrar. Allt går i ämnets egen färg, så att planeten känns igen.
   * Sorten 'sol' är bara ett brus, som färgas i evRitaKlot.
   */
  function evYta(ton, sort) {
    const nyckel = ton + sort;
    if (evRymd.ytor[nyckel]) return evRymd.ytor[nyckel];
    const t = evRgb(ton), fro = (t[0] * 3 + t[1] * 5 + t[2] * 7) % 97, slump = evSlump(fro + 11), yta = new Uint8ClampedArray(EV_YTA_B * EV_YTA_H * 3);
    const mork = t.map(function (k) { return k * 0.38; }), ljus = t.map(function (k) { return k + (255 - k) * 0.55; });
    const kratrar = Array.from({ length: sort === 'berg' ? 13 : 0 }, function () {
      const v = slump() * 6.283, y = slump() * 1.6 - 0.8, r = Math.sqrt(1 - y * y);
      return [Math.cos(v) * r, y, Math.sin(v) * r, 0.1 + slump() * 0.17];
    });
    for (let j = 0, i = 0; j < EV_YTA_H; j++) {
      const lat = ((j + 0.5) / EV_YTA_H - 0.5) * Math.PI, y = Math.sin(lat), rad = Math.cos(lat);
      for (let l = 0; l < EV_YTA_B; l++, i += 3) {
        const x = Math.cos(l / EV_YTA_B * 2 * Math.PI) * rad, z = Math.sin(l / EV_YTA_B * 2 * Math.PI) * rad;
        let v, vitt = 0;
        if (sort === 'sol') { yta[i] = 255 * evBrus(x * 4 + 5, y * 4 + 5, z * 4 + 5, 3); continue; }
        if (sort === 'gas') {
          v = 0.5 + 0.5 * Math.sin(y * 11 + (evBrus(x * 2 + fro, y * 5, z * 2 + 9, 4) - 0.5) * 6);
          const flack = Math.hypot((x - 0.75) * 0.8, (y - 0.32) * 2, z * 0.8);
          vitt = Math.max(0, 1 - flack / 0.42) * 0.7;
        } else if (sort === 'hav') {
          const h = evBrus(x * 1.7 + fro, y * 1.7 + 9, z * 1.7 + 9, 4);
          v = h > 0.52 ? 0.72 + (h - 0.52) * 2 : 0.1 + h * 0.6;
          vitt = Math.max(0, evBrus(x * 2.6 + 30, y * 5 + 30, z * 2.6 + fro, 3) - 0.55) * 3.2 + Math.max(0, Math.abs(y) - 0.86) * 7;
        } else {
          v = 1 - Math.abs(evBrus(x * 2.2 + fro, y * 2.2 + 9, z * 2.2 + 9, 4) * 2 - 1) * 1.9;
          kratrar.forEach(function (k) {
            const a = Math.hypot(x - k[0], y - k[1], z - k[2]) / k[3];
            if (a < 1.25) v += a < 0.85 ? -0.3 : 0.3 * (1.25 - a) / 0.4;
          });
        }
        v = Math.max(0, Math.min(1, v)); vitt = Math.min(0.85, vitt);
        for (let k = 0; k < 3; k++) {
          const f = v < 0.5 ? mork[k] + (t[k] - mork[k]) * v * 2 : t[k] + (ljus[k] - t[k]) * (v * 2 - 1);
          yta[i + k] = f + (255 - f) * vitt;
        }
      }
    }
    return evRymd.ytor[nyckel] = yta;
  }

  /** Klotets form, räknad en gång: för varje pixel dess riktning och var på kartan den ligger. Axeln lutar lite. */
  function evKlotform() {
    if (evRymd.form) return evRymd.form;
    const N = EV_KLOT, R = N / 2 - 1, punkter = [], cl = Math.cos(0.38), sl = Math.sin(0.38);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const nx = (x + 0.5 - N / 2) / R, ny = (y + 0.5 - N / 2) / R, r = Math.hypot(nx, ny), kant = Math.min(1, (1 - r) * R + 1);
      if (kant <= 0) continue;
      const nz = Math.sqrt(Math.max(0, 1 - r * r)), ax = nx * cl + ny * sl, ay = Math.max(-1, Math.min(1, ny * cl - nx * sl));
      punkter.push((y * N + x) * 4, nx, ny, nz, (Math.atan2(ax, nz) / (2 * Math.PI) + 1) * EV_YTA_B,
        Math.min(EV_YTA_H - 1, (Math.asin(ay) / Math.PI + 0.5) * EV_YTA_H | 0) * EV_YTA_B, kant * 255);
    }
    return evRymd.form = new Float32Array(punkter);
  }

  /**
   * Ritar ett klot med dag och natt, pixel för pixel. (lx, ly) pekar mot solen. Ljuset kommer alltid lite
   * framifrån också, annars hade planeterna närmast läsaren visat bara sin nattsida.
   */
  function evRitaKlot(klot, yta, ton, varv, lx, ly) {
    const f = evKlotform(), p = klot.bild.data, sol = !ton, t = ton || [0, 0, 0];
    const langd = Math.hypot(lx, ly) || 1, lz = 0.62, hx = lx / langd * 0.785, hy = ly / langd * 0.785;
    for (let i = 0; i < f.length; i += 7) {
      const o = f[i], nz = f[i + 3], lon = f[i + 4] + varv, l0 = lon | 0, del = lon - l0, rad = f[i + 5];
      const a = (rad + (l0 & 255)) * 3, b = (rad + (l0 + 1 & 255)) * 3;
      if (sol) {
        const c = (rad + ((f[i + 4] * 2 - varv * 0.7 | 0) & 255)) * 3;
        const v = Math.min(1, 0.06 + nz * 0.62 + ((yta[a] + (yta[b] - yta[a]) * del + yta[c]) / 510 - 0.5) * 1.5 + 0.2);
        p[o] = 255; p[o + 1] = 74 + v * 172; p[o + 2] = v * v * v * 190;
      } else {
        const ljus = f[i + 1] * hx + f[i + 2] * hy + nz * lz, dag = ljus < -0.12 ? 0 : Math.min(1, (ljus + 0.12) * 1.15);
        const rand = 1 - nz, luft = rand * rand * rand * (0.25 + dag * 0.95), glans = ljus > 0.9 ? (ljus - 0.9) * 420 : 0, sken = 0.13 + dag * 1.02;
        for (let k = 0; k < 3; k++)
          p[o + k] = (yta[a + k] + (yta[b + k] - yta[a + k]) * del) * sken + (t[k] * 0.55 + 115) * luft + glans;
      }
      p[o + 3] = f[i + 6];
    }
    klot.g.putImageData(klot.bild, 0, 0);
  }

  function evNyttKlot() { const d = evDuk(EV_KLOT, EV_KLOT), g = d.getContext('2d'); return { duk: d, g: g, bild: g.createImageData(EV_KLOT, EV_KLOT), klar: false }; }

  /**
   * Ämneskartan som ett solsystem (2026-12-20, på användarens begäran): mitten är solen och ämnena
   * är planeter i en bana, sedd snett uppifrån. Det valda snurrar fram närmast läsaren, och
   * stjärnorna rusar förbi medan det händer. Banan går att snurra genom att dra i sidled.
   *
   * Planeterna är knappar i sidan, så att de går att tabba till och läsa upp. Kloten, ringarna,
   * stjärnorna och ljuset från solen ritas på en duk bakom (2026-12-26), och knappen bär ikonen och
   * texten. Går duken inte att använda ritar CSS planeterna i stället. Platserna räknas ut här och
   * inte med CSS 3D, för ljuset till planeterna måste följa med. Bilden rör sig bara när kartan
   * syns, och står still för den som valt mindre rörelse.
   *
   * @returns funktion som snurrar fram ett ämne (tomt = mitten); andra argumentet hoppar dit direkt
   */
  function evInitKarta(el, lugnt) {
    const alla = Array.from(el.querySelectorAll('.ev-nod'));
    let noder = [], sol = null, steg = 1, system = null;   // planeterna i det solsystem som visas
    const duk = el.querySelector('canvas'), g = duk.getContext && duk.getContext('2d', { alpha: false });
    el.classList.toggle('ev-karta-ritad', !!g);
    let vrid = 0, mal = 0, lutX = 0, lutY = 0, malX = 0, malY = 0, bredd = 0, hojd = 0, skala = 1, ram = 0, valt = -1, fart = 0, syns = true, drag = null, fall = null;
    let forra = 0, rutor = 0, trog = 16, sparsam = false, ut = 1, himlen = null;
    const solklot = g && evNyttKlot(), MITT = 17;   // solens mitt ligger så här långt ovanför banans

    const ny = function (djup) { return { x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: djup, ton: ['#ffffff', '#dbeafe', '#bfdbfe', '#fde68a'][Math.random() * 4 | 0] }; };
    // Stjärnorna delas mellan omritningarna, annars hoppar himlen varje gång en källa svarar.
    const stjarnor = evRymd.stjarnor = evRymd.stjarnor || Array.from({ length: 170 }, function () { return ny(0.08 + Math.random() * 0.92); });
    const stenar = (function () {
      const s = evSlump(77);
      return Array.from({ length: 84 }, function (_, i) { return { v: (i * 0.618 % 1 + s() * 0.02) * 6.283, d: 0.66 + (s() + s()) * 0.055, y: (s() - 0.5) * 7, r: 0.4 + s() * s() * 1.1 }; });
    })();
    const ljusa = (function () {
      const s = evSlump(5);
      return Array.from({ length: 8 }, function (_, i) { return { x: s(), y: s(), r: 9 + s() * 9, takt: 900 + s() * 1500, ton: ['#bfdbfe', '#ffffff', '#fde68a'][i % 3] }; });
    })();

    /** Den avlägsna himlen: nebulosan och hundratals små stjärnor, tätast i Vintergatan. Ritas en gång per storlek. */
    function byggHimmel() {
      const b = Math.round(bredd * 1.12), h = Math.round(hojd * 1.12), s = evSlump(3), d = himlen || evDuk(1, 1), k = d.getContext('2d');
      d.width = b * skala; d.height = h * skala;
      const dis = evDis(!!system), tak = Math.max(d.width / dis.width, d.height / dis.height);
      k.imageSmoothingQuality = 'high';
      k.drawImage(dis, (d.width - dis.width * tak) / 2, (d.height - dis.height * tak) / 2, dis.width * tak, dis.height * tak);
      for (let i = 0, n = Math.min(900, b * h / 380); i < n; i++) {
        const x = s(), y = i % 3 ? s() : 0.98 - x * b / h * 0.56 + (s() + s() - 1) * 0.34, r = 0.35 + s() * s() * 0.75;
        k.globalAlpha = 0.18 + s() * 0.55;
        k.fillStyle = ['#ffffff', '#cfe0ff', '#ffe9c4', '#ffd2c2'][s() * 4 | 0];
        k.fillRect(x * d.width, y * d.height, r * 1.6 * skala, r * 1.6 * skala);
      }
      himlen = d;
    }

    function himmel(tid, cx, cy, takt) {
      g.globalAlpha = 1;
      g.drawImage(himlen, -bredd * 0.06 - lutX * bredd * 0.018, -hojd * 0.06 - lutY * hojd * 0.018, bredd * 1.12, hojd * 1.12);
      // De ljusaste stjärnorna har sken och ett kors av ljus.
      g.globalCompositeOperation = 'lighter';
      ljusa.forEach(function (s, i) {
        if (bredd < 480 && i > 4) return;
        const x = s.x * bredd - lutX * 9, y = s.y * hojd - lutY * 7, styrka = lugnt ? 0.6 : 0.45 + 0.35 * Math.sin(tid / s.takt + i * 2), r = s.r * (0.75 + styrka * 0.4);
        g.globalAlpha = styrka * 0.7;
        [[0.5, 0.5], [1, 0.07], [0.07, 1]].forEach(function (m) { g.drawImage(evSken(s.ton), x - r * m[0], y - r * m[1], r * 2 * m[0], r * 2 * m[1]); });
      });
      g.globalCompositeOperation = 'source-over';
      g.lineCap = 'round';
      const sx = cx - lutX * 14, sy = cy - lutY * 10, framat = lugnt ? 0 : (0.0007 + fart) * takt;
      stjarnor.forEach(function (s, i) {
        const px = sx + s.x / s.z * bredd * 0.32, py = sy + s.y / s.z * hojd * 0.4;
        s.z -= framat;
        if (s.z < 0.05 || px < -40 || px > bredd + 40 || py < -40 || py > hojd + 40) { stjarnor[i] = ny(0.75 + Math.random() * 0.25); return; }
        const blink = lugnt ? 1 : 0.72 + 0.28 * Math.sin(tid / 600 + i * 1.7);
        g.globalAlpha = Math.min(1, (1.15 - s.z) * blink);
        g.strokeStyle = s.ton;
        g.lineWidth = Math.min(2.6, 0.8 + (1 - s.z) * 1.8);
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(sx + s.x / (s.z + fart * 2.6) * bredd * 0.32 + 0.1, sy + s.y / (s.z + fart * 2.6) * hojd * 0.4);
        g.stroke();
      });
      // Ett stjärnfall då och då.
      if (!lugnt && !fall && Math.random() < 0.003 * takt) fall = { x: bredd * (0.15 + Math.random() * 0.6), y: hojd * Math.random() * 0.25, t: 0 };
      if (fall) {
        fall.t += 0.03 * takt;
        const x = fall.x + fall.t * bredd * 0.3, y = fall.y + fall.t * hojd * 0.3, svans = g.createLinearGradient(x, y, x - 70, y - 38);
        svans.addColorStop(0, '#ffffff'); svans.addColorStop(1, 'rgba(147,197,253,0)');
        g.globalAlpha = Math.max(0, Math.sin(Math.PI * Math.min(1, fall.t)));
        g.strokeStyle = svans; g.lineWidth = 2;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x - 70, y - 38); g.stroke();
        if (fall.t >= 1) fall = null;
      }
      g.globalAlpha = 1;
    }

    /** Halva ringen runt en planet: den bortre halvan före klotet och den främre efter. */
    function ring(n, fram) {
      g.save();
      g.translate(n.x, n.y); g.rotate(-0.28);
      g.strokeStyle = n.ring;
      [[1.42, 0.09, 0.45], [1.62, 0.2, 0.85], [1.86, 0.1, 0.55]].forEach(function (b) {
        g.globalAlpha = b[2] * (fram ? 1 : 0.55); g.lineWidth = n.r * b[1];
        g.beginPath(); g.ellipse(0, 0, n.r * b[0], n.r * b[0] * 0.27, 0, fram ? 0 : Math.PI, fram ? Math.PI : 2 * Math.PI); g.stroke();
      });
      g.restore();
    }

    function planet(n, i, tid) {
      // Klotet räknas om varannan bild, och var fjärde om enheten inte hinner med.
      const tur = sparsam ? 4 : 2;
      if (!n.klot) n.klot = evNyttKlot();
      if (!n.klot.klar || lugnt || (rutor + i) % tur === 0) {
        if (!evRymd.ytor[n.ton + n.sort]) {
          if (n.vantar) return bestall();   // högst en ny yta per bild, så att det inte hackar
          evYta(n.ton, n.sort);
        }
        evRitaKlot(n.klot, evYta(n.ton, n.sort), n.rgb, tid / 230 + i * 40, n.solX - n.x, n.solY - n.y);
        n.klot.klar = true;
      }
      const r = n.r, sken = r * (i === valt ? 2.5 : 1.95);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = (i === valt ? 0.85 : 0.3 + n.djup * 0.16);
      g.drawImage(evSken(n.ton), n.x - sken, n.y - sken, sken * 2, sken * 2);
      g.globalCompositeOperation = 'source-over';
      if (n.ring) ring(n, false);
      g.globalAlpha = 1;
      g.drawImage(n.klot.duk, n.x - r, n.y - r, r * 2, r * 2);
      // Dis över det som är långt bort.
      if (n.djup < 0.6) { g.globalAlpha = (0.6 - n.djup) * 0.5; g.fillStyle = '#0a1030'; g.beginPath(); g.arc(n.x, n.y, r, 0, 2 * Math.PI); g.fill(); }
      if (n.ring) ring(n, true);
      g.globalAlpha = 1;
    }

    function solen(tid, x, y, r) {
      const andas = lugnt ? 1 : 1 + Math.sin(tid / 1900) * 0.035;
      if (!solklot.klar || lugnt || rutor % (sparsam ? 6 : 3) === 0) { evRitaKlot(solklot, evYta('#ffffff', 'sol'), null, tid / 420, 0, 1); solklot.klar = true; }
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.5; g.drawImage(evSken('#f97316'), x - r * 4.6, y - r * 4.6, r * 9.2, r * 9.2);
      g.globalAlpha = 0.8; g.drawImage(evSken('#fbbf24'), x - r * 2.3 * andas, y - r * 2.3 * andas, r * 4.6 * andas, r * 4.6 * andas);
      [1, -1].forEach(function (hall) {
        const R = r * (hall > 0 ? 2.75 : 2.3) * andas;
        g.save(); g.translate(x, y); g.rotate(hall * tid / 26000 + hall); g.globalAlpha = 0.85;
        g.drawImage(evKorona(), -R, -R, R * 2, R * 2); g.restore();
      });
      g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
      g.drawImage(solklot.duk, x - r, y - r, r * 2, r * 2);
    }

    function rita(tid) {
      ram = 0;
      if (!el.isConnected) return stada();
      if (!bredd) return;
      if (lugnt) tid = 0;
      const gick = tid - forra;
      if (gick < 11 && !lugnt) return bestall();   // 120 Hz-skärmar: 60 bilder i sekunden räcker
      forra = tid;
      const takt = Math.min(3, gick / 16.7);
      rutor++;
      // Hinner enheten inte med ritas duken grövre, i stället för att hacka.
      if (gick < 250) trog += (gick - trog) * 0.04;
      if (trog > 30 && rutor > 50 && !sparsam && !lugnt) { sparsam = true; mat(true); }
      if (g && !himlen) byggHimmel();

      const kvar = mal - vrid;
      vrid = lugnt || Math.abs(kvar) < 0.002 ? mal : vrid + kvar * (1 - Math.pow(0.87, takt));
      ut = lugnt ? 1 : ut + (1 - ut) * (1 - Math.pow(0.92, takt));
      // Kameran svävar sakta av sig själv, och följer pekaren när den är över kartan.
      const svav = lugnt ? 0 : 1, mjuk = 1 - Math.pow(0.93, takt);
      lutX += (malX + svav * Math.sin(tid / 4700) * 0.4 - lutX) * mjuk; lutY += (malY + svav * Math.cos(tid / 6100) * 0.4 - lutY) * mjuk;
      fart = fart < 0.0004 ? 0 : fart * Math.pow(0.94, takt);
      const rx = (bredd / 2 - Math.min(64, bredd * 0.15)) * ut, ry = hojd * (0.33 + lutY * 0.008) * ut, cx = bredd / 2 + lutX * 3, cy = hojd * 0.47 - MITT;
      // På en smal skärm trycks planeterna ut mot sidorna, så att namnen inte krockar.
      const form = bredd < 480 ? 0.5 : 0.85, x = function (v) { const c = Math.cos(v); return Math.sign(c) * Math.pow(Math.abs(c), form) * rx; };
      // Banan är ljusast närmast läsaren.
      if (g) {
        himmel(tid, cx, cy, takt);
        const banljus = g.createLinearGradient(0, cy - ry, 0, cy + ry);
        banljus.addColorStop(0, 'rgba(147,197,253,.14)'); banljus.addColorStop(1, 'rgba(191,219,254,.5)');
        g.strokeStyle = banljus; g.lineWidth = 1.4;
        g.beginPath();
        for (let v = 0; v < 6.32; v += 0.05) g.lineTo(cx + x(v), cy + Math.sin(v) * ry);
        g.stroke();
      }

      const svaj = lugnt ? 0 : Math.sin(tid / 5300) * 0.03;
      let vantar = false;
      noder.forEach(function (n, i) {
        const v = i * steg + vrid + svaj + Math.PI / 2, djup = (Math.sin(v) + 1) / 2;   // 1 = närmast
        const gunga = lugnt ? 0 : Math.sin(tid / 1100 + i * 1.3) * 2.5, storlek = (0.74 + djup * 0.34) * (i === valt ? 1.12 : 1);
        n.djup = djup; n.v = v; n.solX = cx; n.solY = cy; n.r = n.radie * storlek;
        n.x = cx + x(v) + lutX * (djup - 0.4) * 24; n.y = cy + Math.sin(v) * ry + lutY * (djup - 0.4) * 14 + gunga;
        n.vantar = vantar; vantar = vantar || !evRymd.ytor[n.ton + n.sort];
        // Ikonen ska ligga mitt på klotet, hur många rader texten under än har.
        n.el.style.transform = 'translate(-50%,-50%) translate(' + n.x.toFixed(1) + 'px,' + (n.y + n.lyft * storlek).toFixed(1) + 'px) scale(' + storlek.toFixed(3) + ')';
        const z = Math.round(djup * 20);   // den som är närmast ligger överst, så att den går att trycka på
        if (n.ordning !== z) { n.ordning = z; n.el.style.zIndex = z; n.el.style.setProperty('--djup', (0.84 + djup * 0.16).toFixed(2)); }
      });
      sol.el.style.transform = 'translate(-50%,-50%) translate(' + (cx - bredd / 2).toFixed(1) + 'px,' + (sol.lyft - MITT).toFixed(1) + 'px)';
      if (!g) { if (!lugnt && syns) bestall(); return; }

      noder.forEach(function (n, i) {
        // Svansen efter planeten i banan.
        g.strokeStyle = n.ton; g.lineCap = 'butt';
        for (let k = 0; k < 9; k++) {
          const a = n.v + 0.06 + k * 0.055;
          g.globalAlpha = (1 - k / 9) * (0.2 + n.djup * 0.45); g.lineWidth = (1 - k / 9) * 3.4 * (0.5 + n.djup * 0.6);
          g.beginPath(); g.moveTo(cx + x(a), cy + Math.sin(a) * ry); g.lineTo(cx + x(a + 0.057), cy + Math.sin(a + 0.057) * ry); g.stroke();
        }
        // Ljuset från solen till planeten, med en puls som vandrar utåt. Rakt framåt böjs det runt solens namn,
        // utåt sett från mitten. Sidan byts mjukt, så att strålen inte hoppar när planeten passerar.
        const dx = n.x - cx, dy = n.y - cy, langd = Math.hypot(dx, dy) || 1, mot = Math.abs(dx) > langd * 0.2 ? Math.sign(dx) : n.mot || 1;
        n.mot = mot; n.sida = lugnt || n.sida == null ? mot : n.sida + (mot - n.sida) * mjuk;
        const boj = (0.12 + 0.68 * Math.pow(Math.max(0, dy / langd), 6)) * n.sida;
        const bx = cx + dx / 2 + dy * boj, by = cy + dy / 2 - dx * boj, ljus = g.createLinearGradient(cx, cy, n.x, n.y);
        ljus.addColorStop(0, 'rgba(251,191,36,.75)'); ljus.addColorStop(1, n.ton);
        g.lineCap = 'round'; g.strokeStyle = ljus;
        g.beginPath(); g.moveTo(cx, cy); g.quadraticCurveTo(bx, by, n.x, n.y);
        if (i === valt) { g.globalAlpha = 0.28; g.lineWidth = 10; g.stroke(); }
        g.globalAlpha = i === valt ? 0.95 : 0.2 + n.djup * 0.16; g.lineWidth = i === valt ? 3 : 1.4; g.stroke();
        if (lugnt) return;
        const p = (tid / (i === valt ? 1100 : 2800) + i * 0.37) % 1, q = 1 - p, s = i === valt ? 13 : 7;
        g.globalCompositeOperation = 'lighter'; g.globalAlpha = Math.sin(Math.PI * p);
        g.drawImage(evSken(i === valt ? '#fef3c7' : n.ton), q * q * cx + 2 * q * p * bx + p * p * n.x - s, q * q * cy + 2 * q * p * by + p * p * n.y - s, s * 2, s * 2);
        g.globalCompositeOperation = 'source-over';
      });
      g.globalAlpha = 1;

      const balte = function (fram) {
        for (let i = 0, antal = bredd < 480 || sparsam ? 46 : stenar.length; i < antal; i++) {
          const s = stenar[i], v = s.v + (lugnt ? 0 : tid / 60000) + vrid * 0.4, d = (Math.sin(v) + 1) / 2;
          if (d > 0.5 !== fram) continue;
          const r = s.r * (0.55 + d * 0.7);
          g.globalAlpha = 0.25 + d * 0.5; g.fillStyle = i % 3 ? '#b9a993' : '#e8dcc6';
          g.beginPath(); g.arc(cx + x(v) * s.d, cy + Math.sin(v) * ry * s.d + s.y * (0.4 + d * 0.6), r, 0, 6.283); g.fill();
        }
        g.globalAlpha = 1;
      };
      // Bakifrån och fram: det som är bortom solen, solen, och sedan det som är närmare än den.
      const ordnade = noder.map(function (n, i) { return i; }).sort(function (a, b) { return noder[a].djup - noder[b].djup; });
      balte(false);
      ordnade.forEach(function (i) { if (noder[i].djup < 0.5) planet(noder[i], i, tid); });
      solen(tid, cx, cy, sol.radie);
      balte(true);
      ordnade.forEach(function (i) { if (noder[i].djup >= 0.5) planet(noder[i], i, tid); });
      if (!lugnt && syns) bestall();
    }
    function bestall() { if (!ram) ram = requestAnimationFrame(rita); }
    function mat(tvinga) {
      if (!el.isConnected) return stada();
      // Först läses allt, sedan skrivs det.
      noder.concat(sol || []).forEach(function (n) {
        const i = n.el.firstElementChild;
        if (!i.offsetWidth) return;
        n.radie = i.offsetWidth / 2; n.lyft = n.el.offsetHeight / 2 - i.offsetTop - i.offsetHeight / 2;
      });
      const b = el.clientWidth, h = el.clientHeight, tathet = Math.min(sparsam ? 1 : 2, window.devicePixelRatio || 1);
      if (g && (tvinga === true || b !== bredd || h !== hojd || tathet !== skala)) {
        skala = tathet; bredd = b; hojd = h;
        duk.width = b * skala; duk.height = h * skala;
        g.setTransform(skala, 0, 0, skala, 0, 0);
        if (b) byggHimmel();
      }
      bredd = b; hojd = h;
      bestall();
    }
    /** Sidan har ritats om och den här kartan är borta: lämna tillbaka minnet genast. */
    function stada() {
      if (matare) matare.disconnect();
      if (vaktare) vaktare.disconnect();
      window.removeEventListener('resize', mat);
      if (himlen) himlen.width = himlen.height = 0;
      duk.width = duk.height = 0; bredd = 0; himlen = null;
    }

    const matare = window.ResizeObserver ? new ResizeObserver(mat) : null;
    const vaktare = window.IntersectionObserver ? new IntersectionObserver(function (poster) {
      if (!el.isConnected) return stada();
      syns = poster[poster.length - 1].isIntersecting;
      if (syns) bestall();
    }) : null;
    if (vaktare) vaktare.observe(el);

    // Dra i sidled för att snurra. Ett drag är inget klick, så planeten under fingret väljs inte.
    el.addEventListener('pointerdown', function (e) { if (e.isPrimary) drag = { x: e.clientX, vrid: mal, flyttad: false }; });
    el.addEventListener('pointermove', function (e) {
      if (drag) {
        const dx = e.clientX - drag.x;
        if (Math.abs(dx) > 8) drag.flyttad = true;
        if (drag.flyttad) { mal = drag.vrid - dx / bredd * 4; bestall(); }
      }
      if (lugnt || e.pointerType === 'touch') return;
      const r = el.getBoundingClientRect();
      malX = (e.clientX - r.left) / r.width * 2 - 1; malY = (e.clientY - r.top) / r.height * 2 - 1;
      bestall();
    });
    el.addEventListener('pointerleave', function () { malX = malY = 0; drag = null; bestall(); });
    el.addEventListener('pointercancel', function () { drag = null; });
    el.addEventListener('click', function (e) {
      if (drag && drag.flyttad) { e.stopPropagation(); e.preventDefault(); }
      drag = null;
    }, true);

    /** Byter solsystem. Planeterna i det andra göms, och de nya snurrar in. */
    function bytSystem(min) {
      if (system === min) return false;
      system = min;
      el.classList.toggle('ev-karta-min', min);
      alla.forEach(function (n) { n.hidden = n.classList.contains('ev-nod-min') !== min; });
      const visas = alla.filter(function (n) { return !n.hidden; }).map(function (n) {
        return { el: n, ton: n.style.getPropertyValue('--ton').trim(), radie: 30, lyft: MITT };
      });
      sol = visas.find(function (n) { return n.el.classList.contains('ev-nod-mitt'); });
      noder = visas.filter(function (n) { return n !== sol; });
      noder.forEach(function (n, i) {
        n.rgb = evRgb(n.ton);
        n.sort = ['hav', 'berg', 'gas'][i % 3];
        // Den valda bilens planeter bär en ring, så att de går att skilja från de allmänna.
        if (min) n.ring = 'rgb(' + n.rgb.map(function (k) { return Math.round(k + (255 - k) * 0.45); }).join(',') + ')';
      });
      steg = 2 * Math.PI / noder.length;
      el.parentNode.querySelectorAll('.ev-system button').forEach(function (k) { k.setAttribute('aria-pressed', String((k.dataset.hubb === 'Min elbil') === min)); });
      // I vila står planeterna på var sida om solen, inte rakt bakom den.
      mal = steg / 2;
      vrid = mal - 1.6;
      ut = 0.55;
      if (matare) { matare.disconnect(); matare.observe(el); visas.forEach(function (n) { matare.observe(n.el); }); }
      mat(true);
      return true;
    }
    if (!matare) window.addEventListener('resize', mat);

    return function (namn, direkt) {
      const bytt = bytSystem(evArMin(namn));
      valt = noder.findIndex(function (n) { return n.el.dataset.vidKanal === namn && !!namn; });
      if (valt >= 0) {
        // Kortaste vägen runt.
        const mot = -valt * steg;
        mal = mot + Math.round((vrid - mot) / (2 * Math.PI)) * 2 * Math.PI;
        if (direkt) vrid = mal;
      }
      if (direkt) { vrid = mal; ut = 1; } else if (!lugnt) fart = bytt ? 0.09 : 0.035;
      bestall();
    };
  }

  /**
   * Scrollar varje synlig jämförelsetabell så att raden med den valda bilen (data-vald) står
   * mitt i rutan. Dolda tabeller (annan flik, annat blad) hoppas över: de har ingen layout
   * att mäta, och rullas när de visas.
   */
  function evScrollaTillValdBil(rot) {
    (rot || document).querySelectorAll('.ev-fact-scroll').forEach(function (ruta) {
      const rad = ruta.querySelector('[data-vald]');
      if (rad && ruta.offsetParent && ruta.clientHeight) evRullaTillRad(ruta, rad, false);
    });
  }

  // offsetTop och inte getBoundingClientRect: raderna är lutade.
  function evRullaTillRad(ruta, rad, mjukt) {
    ruta.scrollTo({ top: rad.offsetTop - (ruta.clientHeight - rad.offsetHeight) / 2, behavior: mjukt ? 'smooth' : 'auto' });
  }

  /**
   * Topplistan som en trumma: raderna nära över- och underkanten viker sig bakåt, mitten är rak.
   * Högst upp och längst ner i listan rätas kanten ut, annars gick första och sista raden inte
   * att läsa. Samma mätregler som i evInitVagg: alla mått läses en gång, innan något skrivs.
   */
  function evInitTopplista(slide) {
    const ruta = slide.querySelector('.ev-fact-scroll');
    if (!ruta) return;
    const rader = Array.from(ruta.children);
    const lugnt = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    let matt = null, halva = 0, langst = 0, vantar = false;

    function luta() {
      vantar = false;
      if (lugnt) return;
      if (!matt) {
        halva = ruta.clientHeight / 2;
        if (!halva) return;   // dold lista: ResizeObserver mäter när den visas
        langst = ruta.scrollHeight - ruta.clientHeight;
        matt = rader.map(r => ({ r: r, mitt: r.offsetTop + r.offsetHeight / 2, hojd: r.offsetHeight, satt: '' }));
      }
      const topp = ruta.scrollTop, centrum = topp + halva;
      const uppe = Math.min(1, topp / 90), nere = Math.min(1, Math.max(0, langst - topp) / 90);
      matt.forEach(function (m) {
        const avstand = m.mitt - centrum;
        if (Math.abs(avstand) > halva + m.hojd) return;
        const y = Math.max(-1.1, Math.min(1.1, avstand / halva)), k = y < 0 ? uppe : nere;
        const t = 'perspective(620px) translateZ(' + (-70 * k * y * y * y * y).toFixed(1) + 'px) rotateX(' + (-50 * k * y * y * y * y * y).toFixed(1) + 'deg)';
        if (t === m.satt) return;
        m.satt = t;
        m.r.style.transform = t;
        m.r.style.opacity = (1 - 0.5 * k * y * y * y * y).toFixed(2);
      });
    }
    function bestall() { if (!vantar) { vantar = true; requestAnimationFrame(luta); } }
    ruta.addEventListener('scroll', bestall, { passive: true });
    if (window.ResizeObserver) new ResizeObserver(function () { matt = null; bestall(); }).observe(ruta);
    bestall();

    slide.querySelectorAll('[data-till]').forEach(function (knapp) {
      knapp.addEventListener('click', function () {
        const rad = rader[knapp.dataset.till - 1];
        evRullaTillRad(ruta, rad, !lugnt);
        rad.classList.remove('ev-rl-blink');
        void rad.offsetWidth;
        rad.classList.add('ev-rl-blink');
      });
    });
  }

  // ===== CHATTBOT =====
  let chatHistory = (function(){ try{ return JSON.parse(localStorage.getItem('ev-chat')||'[]'); }catch(e){ return []; } })();
  let evChatExpanded = (function(){ try{ return localStorage.getItem('ev-chat-max') === '1'; }catch(e){ return false; } })();

  // ── Demospärr: alla utan prenumeration får EV_DEMO_MAX frågor per rullande timme ──
  // Prenumerationsfrågor (Vad ingår-knappen) och omförsök räknas inte.
  // Samma konto som Bilrådgivningen/Bränslekostnad via ca_token på elitrobban.se.
  //
  // ÄNDRAT 2026-08-22, två fel i samma spärr:
  //
  //  1. Ett KONTO gav obegränsat. evIsLoggedIn() frågade bara om det fanns ett token, så ett
  //     gratiskonto gav bort precis det prenumerationen säljer — samma fel som bensinkostnad.js
  //     hade fram till 08-20 och som bcHasUnlimited() rättade. Nu krävs ca_status === 'active'.
  //     Man behöver inte vara inloggad alls för att chatta.
  //  2. Gränsen var 3 frågor LIVSTID. Nu 30 per rullande timme, samma tal som sökningarna i
  //     CarAdvice hade då (höjt sedan, se CarController.SEARCHES_PER_HOUR). Varje fråga är ett riktigt Groq-anrop, så
  //     till skillnad från bränslekalkylatorn finns här en faktisk kostnad att bromsa.
  var EV_DEMO_MAX = 30;
  var EV_DEMO_WINDOW_MS = 3600000;
  var evAuthValid = null; // null = ej serververifierad; true/false = svar från /api/auth/me
  function evIsLoggedIn() {
    if (document.body.classList.contains('logged-in')) return true; // WP-inloggad
    if (evAuthValid !== null) return evAuthValid;                   // serververifierat
    return !!localStorage.getItem('ca_token');                      // optimistiskt innan koll
  }
  /**
   * Obegränsat kräver AKTIV PRENUMERATION, inte bara ett konto. Spegling av bcHasUnlimited()
   * i bensinkostnad.js, inklusive gränsfallen: en prenumerant får inte låsas ute när servern
   * kallstartar (cachat ca_status gäller tills serverkollen svarat), och ett gammalt
   * ca_status='active' utan giltigt token ger inte tillgång.
   */
  function evHasUnlimited() {
    if (document.body.classList.contains('logged-in')) return true; // sajtägarens genväg, se nedan
    if (evAuthValid === false) return false;
    // Token KRÄVS, inte bara statusen. Utan det villkoret räckte ett kvarglömt
    // ca_status='active' i webbläsarlagret för att stänga av räkningen helt, medan
    // statusbaren ovanför appen (ev-charging.js) samtidigt visade 'Demo 30 av 30' —
    // den kräver token. Två olika svar på samma fråga såg ut som en trasig räknare.
    return localStorage.getItem('ca_status') === 'active' && !!localStorage.getItem('ca_token');
  }
  /** Tidsstämplar inom fönstret. Trasigt/gammalt värde ger tom lista — hellre släppa igenom. */
  function evDemoTimes() {
    var grans = Date.now() - EV_DEMO_WINDOW_MS;
    try {
      var raw = JSON.parse(localStorage.getItem('ev_demo_times') || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter(function(t) { return typeof t === 'number' && t >= grans; });
    } catch (e) { return []; }
  }
  function evDemoRemaining() {
    return Math.max(0, EV_DEMO_MAX - evDemoTimes().length);
  }
  function evConsumeDemo() {
    var times = evDemoTimes();
    times.push(Date.now());
    try { localStorage.setItem('ev_demo_times', JSON.stringify(times)); } catch (e) {}
    evUpdateChatDemoUI();
    // Statusbaren ovanfor appen (ev-charging.js) laser samma nyckel men vet inte nar den
    // andras - utan puffen star den kvar pa full pott medan chatten raknar ner.
    if (typeof window.evRefreshQuotaBar === 'function') window.evRefreshQuotaBar();
  }
  function evUpdateChatDemoUI() {
    var bar = document.getElementById('ev-chat-demobar');
    if (!bar) return;
    bar.style.display = 'flex'; // alltid synlig — Info & prenumeration-knappen ska alltid finnas
    var info = document.getElementById('ev-chat-demoinfo');
    if (evHasUnlimited()) { if (info) info.textContent = ''; return; } // dölj demoräknaren, behåll knappen
    var left = document.getElementById('ev-chat-demoleft');
    var rem = evDemoRemaining();
    if (left) left.textContent = rem;
    if (info) info.innerHTML = rem > 0
      ? 'Demoläge · <b>' + rem + ' gratis fråg' + (rem === 1 ? 'a' : 'or') + ' kvar denna timme</b>'
      : 'Demo slut · <b>prenumerera för obegränsat</b>';
  }

  // Statiskt info-kort i chatten — ingen AI/backend-anrop, räknas aldrig mot demogränsen
  function evShowSubscriptionInfo() {
    var msgs = document.getElementById("ev-chat-messages");
    if (!msgs) return;
    var outer = document.createElement("div");
    outer.className = "ev-chat-svar";
    outer.innerHTML = evChattAnsikte();
    var bubble = document.createElement("div");
    bubble.className = "ev-chat-bubble bot";
    bubble.innerHTML =
      '<div style="font-weight:800;margin-bottom:6px">💳 Prenumeration – 29 kr/mån</div>' +
      '<div style="font-size:.82rem;opacity:.85;margin-bottom:8px">Utan prenumeration är tjänsterna begränsade till 30 frågor i timmen. Som prenumerant får du <b>allt obegränsat</b>:</div>' +
      '<div style="display:flex;flex-direction:column;gap:5px;font-size:.82rem">' +
        '<div>🚗 <b>AI Bilrådgivning</b> – obegränsad chatt och bilförslag</div>' +
        '<div>⚡ <b>AI EV Laddassistent</b> – obegränsad chatt, laddstationer och ruttplanering</div>' +
        '<div>⛽ <b>Bränslekostnadsberäkning</b> – obegränsade beräkningar</div>' +
      '</div>' +
      '<div style="font-size:.75rem;opacity:.6;margin-top:8px">Avbryt när som helst.</div>';
    var cta = document.createElement("button");
    cta.textContent = "Prenumerera – 29 kr/mån →";
    cta.style.cssText = "margin-top:10px;width:100%;background:linear-gradient(135deg,#2563eb,#4f46e5);color:#fff;border:none;border-radius:9px;padding:9px 14px;font-size:.82rem;font-weight:800;cursor:pointer";
    cta.onclick = evOpenSubscribePopup;
    bubble.appendChild(cta);
    outer.appendChild(bubble);
    msgs.appendChild(outer);
    msgs.scrollTop = msgs.scrollHeight;
    if (!chatIsOpen()) chatSetOpen(true); // öppna chatten om stängd
  }
  function evVerifyLogin() {
    var token = localStorage.getItem('ca_token');
    if (!token) { evAuthValid = false; evUpdateChatDemoUI(); return; }
    fetch('https://caradvice.onrender.com/api/auth/me', { headers: { 'Authorization': 'Bearer ' + token } })
      .then(function(res) {
        if (res.ok) { evAuthValid = true; return res.json().then(function(u){ if (u && u.subscriptionStatus) localStorage.setItem('ca_status', u.subscriptionStatus); }); }
        if (res.status === 401 || res.status === 403) {
          evAuthValid = false;
          localStorage.removeItem('ca_token'); localStorage.removeItem('ca_email'); localStorage.removeItem('ca_status');
        }
      }).catch(function(){}).then(function(){ evUpdateChatDemoUI(); });
  }
  function evOpenSubscribePopup() {
    if (window.evOpenSubscribe) { window.evOpenSubscribe(); return; }
    window.open('https://caradvice.onrender.com/subscribe.html?from=elbilsladdning', '_blank', 'width=480,height=650,resizable=yes');
  }

  // ── Chatboten vaknar när sidan landat ─────────────────────────────────────
  //
  // Boten satt stilla i hörnet och sågs inte: den som inte redan visste att den fanns
  // rullade förbi. Uppvakningen är därför en SEKVENS, inte en ikon till — ringar som
  // slår ut, roboten som bootar (ögonen tänds, antennen gnistrar) och en hälsning som
  // säger vad den kan. Sedan andas halon vidare tills chatten öppnats.
  //
  // Spelas en gång per sidvisning, och aldrig ovanpå en chatt som redan är öppen.
  let evChatVackt = false;

  function evLugnaChatbot() {
    const wrap = document.querySelector(".ev-chat-fab-wrap");
    if (wrap) wrap.classList.remove("ev-lockar", "ev-hej", "ev-vaknar");
  }

  function vackChatboten() {
    if (evChatVackt) return;
    const wrap = document.querySelector(".ev-chat-fab-wrap");
    if (!wrap) return;
    evChatVackt = true;
    if (chatIsOpen()) return;

    const lugnt = evMindreRorelse();
    wrap.classList.add("ev-lockar");
    if (!lugnt) {
      wrap.classList.add("ev-vaknar");
      setTimeout(function () { wrap.classList.remove("ev-vaknar"); }, 1900);
    }

    const label = wrap.querySelector(".ev-chat-fab-label");
    if (label) {
      label.textContent = "👋 Hej!";
      // Etiketten delas med ruttipset (triggerRouteProactiveMessage). Skriv bara tillbaka
      // om det fortfarande är VÅR text som står där, annars klottrar vi över dess besked.
      //
      // Jämförelsen får INTE vara mot hela strängen: WordPress emoji-skript byter ut varje
      // emoji i sidan mot en <img class="emoji">, så textContent läser " Hej!" utan vinken
      // — mätt i skarpt läge mot den riktiga sidan. En likhetsjämförelse hade därför aldrig
      // slagit till och etiketten hade stått kvar på "Hej!" för alltid.
      setTimeout(function () {
        if (label.textContent.indexOf("Hej!") >= 0) label.textContent = "✨ Fråga AI";
      }, 9000);
    }

    setTimeout(function () { if (!chatIsOpen()) wrap.classList.add("ev-hej"); }, lugnt ? 0 : 700);
    setTimeout(function () { wrap.classList.remove("ev-hej"); }, 9000);
  }

  /**
   * Väntar tills splashlagret faktiskt är borta innan boten vaknar.
   *
   * Signalen `ev-splash-klar` går när splashen SLÄPPER scrollen, inte när den är borta —
   * däremellan ligger ~1,3 s täckande yta, och en uppvakning som spelas där syns inte alls.
   * Rullningen ska ske just då (bakom lagret), uppvakningen efter.
   */
  function evVackChatbotenNarSidanSyns() {
    let forsok = 0;
    (function vanta() {
      if (document.querySelector(".ev-splash")) {
        if (++forsok > 160) return; // ~40 s: splashen hänger kvar, då avstår vi hellre
        setTimeout(vanta, 250);
        return;
      }
      setTimeout(vackChatboten, 450);
    })();
  }

  /**
   * El-gubben. Samma figur i knappen, i chattens huvud och vid varje svar. Färgerna ligger i <defs>, och
   * de slutar gälla om en annan kopia med samma id döljs. Därför får varje plats sitt eget id.
   * @param huvud true ger bara huvudet, för de små runda bilderna
   */
  function evGubbe(id, huvud) {
    return `<svg viewBox="${huvud ? "9 -1 26 25" : "0 0 44 52"}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <!-- EL-GUBBEN (2026-09-29): egen figur, pärlvita rullar som en laddkabel i ringar,
           laddkontakt som antenn och batterimärke på bröstet. Ritad helt i SVG — de gamla
           gnistorna var emoji i <text>, som renderades olika i varje webbläsare. -->
      <defs>
        <radialGradient id="${id}Huvud" cx="36%" cy="30%" r="75%"><stop offset="0%" stop-color="#ffffff"/><stop offset="70%" stop-color="#e3ecfb"/><stop offset="100%" stop-color="#b9cbee"/></radialGradient>
        <radialGradient id="${id}Rulle" cx="38%" cy="28%" r="80%"><stop offset="0%" stop-color="#ffffff"/><stop offset="65%" stop-color="#dbe6f8"/><stop offset="100%" stop-color="#9fb6e3"/></radialGradient>
        <linearGradient id="${id}Skugga" x1="0" y1="0" x2="0" y2="1"><stop offset="45%" stop-color="#1e3a8a" stop-opacity="0"/><stop offset="100%" stop-color="#1e3a8a" stop-opacity=".32"/></linearGradient>
        <radialGradient id="${id}Golv" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#000" stop-opacity=".45"/><stop offset="100%" stop-color="#000" stop-opacity="0"/></radialGradient>
        <linearGradient id="${id}Batteri" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#4ade80"/><stop offset="100%" stop-color="#16a34a"/></linearGradient>
      </defs>
      <!-- 3D: skugga på golvet under figuren -->
      <ellipse cx="22" cy="50.2" rx="9" ry="1.6" fill="url(#${id}Golv)"/>
      <!-- laddkontakten på huvudet: två stift och en liten glödande topp -->
      <rect x="19.2" y="0.6" width="1.5" height="3.2" rx=".6" fill="#94a3b8"/>
      <rect x="23.3" y="0.6" width="1.5" height="3.2" rx=".6" fill="#94a3b8"/>
      <rect x="17.8" y="3.2" width="8.4" height="3.4" rx="1.4" fill="#1e3a8a"/>
      <circle class="ev-bot-antenna" cx="22" cy="4.9" r="1" fill="#4ade80"/>
      <!-- huvud -->
      <ellipse cx="22" cy="13.5" rx="10.5" ry="8.6" fill="url(#${id}Huvud)" stroke="#7f9bd0" stroke-width=".8"/>
      <ellipse cx="22" cy="13.5" rx="10.5" ry="8.6" fill="url(#${id}Skugga)"/>
      <ellipse cx="17.4" cy="8.6" rx="3.6" ry="1.7" fill="#fff" opacity=".9" transform="rotate(-18 17.4 8.6)"/>
      <!-- ögon, glans och rosiga kinder -->
      <ellipse class="ev-bot-eye" cx="18.2" cy="13" rx="2.1" ry="2.5" fill="#0f1f4d"/>
      <ellipse class="ev-bot-eye" cx="25.8" cy="13" rx="2.1" ry="2.5" fill="#0f1f4d"/>
      <circle cx="18.9" cy="12.1" r=".8" fill="#fff"/>
      <circle cx="26.5" cy="12.1" r=".8" fill="#fff"/>
      <ellipse cx="14.6" cy="16.4" rx="1.8" ry="1.1" fill="#fda4af" opacity=".75"/>
      <ellipse cx="29.4" cy="16.4" rx="1.8" ry="1.1" fill="#fda4af" opacity=".75"/>
      <path d="M18.8 17.2 Q22 20 25.2 17.2" stroke="#1e3a8a" stroke-width="1.3" fill="none" stroke-linecap="round"/>
      ${huvud ? "" : `<!-- kroppen: tre rullar, smalare nedåt -->
      <ellipse cx="22" cy="43.6" rx="8.6" ry="5.2" fill="url(#${id}Rulle)" stroke="#7f9bd0" stroke-width=".7"/>
      <ellipse cx="22" cy="43.6" rx="8.6" ry="5.2" fill="url(#${id}Skugga)"/>
      <ellipse cx="18.7" cy="41.0" rx="2.9" ry="1.0" fill="#fff" opacity=".85"/>
      <ellipse cx="22" cy="36.6" rx="10.6" ry="5.8" fill="url(#${id}Rulle)" stroke="#7f9bd0" stroke-width=".7"/>
      <ellipse cx="22" cy="36.6" rx="10.6" ry="5.8" fill="url(#${id}Skugga)"/>
      <ellipse cx="18.0" cy="33.7" rx="3.6" ry="1.2" fill="#fff" opacity=".85"/>
      <ellipse cx="22" cy="28.8" rx="12" ry="6.3" fill="url(#${id}Rulle)" stroke="#7f9bd0" stroke-width=".7"/>
      <ellipse cx="22" cy="28.8" rx="12" ry="6.3" fill="url(#${id}Skugga)"/>
      <ellipse cx="17.4" cy="25.7" rx="4.1" ry="1.3" fill="#fff" opacity=".85"/>
      <!-- vänster arm vilar, höger arm vinkar -->
      <ellipse cx="9.2" cy="32" rx="3.9" ry="6.2" fill="url(#${id}Rulle)" stroke="#7f9bd0" stroke-width=".7" transform="rotate(18 9.2 32)"/>
      <ellipse cx="9.2" cy="32" rx="3.9" ry="6.2" fill="url(#${id}Skugga)" transform="rotate(18 9.2 32)"/>
      <ellipse cx="7.7" cy="28.9" rx="1.3" ry="1.2" fill="#fff" opacity=".85" transform="rotate(18 9.2 32)"/>
      <g class="ev-bot-arm">
      <ellipse cx="35.4" cy="23.4" rx="3.7" ry="6.2" fill="url(#${id}Rulle)" stroke="#7f9bd0" stroke-width=".7" transform="rotate(-32 35.4 23.4)"/>
      <ellipse cx="35.4" cy="23.4" rx="3.7" ry="6.2" fill="url(#${id}Skugga)" transform="rotate(-32 35.4 23.4)"/>
      <ellipse cx="34.0" cy="20.3" rx="1.3" ry="1.2" fill="#fff" opacity=".85" transform="rotate(-32 35.4 23.4)"/>
      <!-- gnista vid den vinkande handen -->
      <path d="M40.2 13.6 L38.4 17.4 L40.4 17 L39.2 20.6 L42.4 15.8 L40.3 16.2 Z" fill="#facc15" stroke="#ca8a04" stroke-width=".4" stroke-linejoin="round"/>
      </g>
      <!-- batterimärket på bröstet -->
      <rect x="17.4" y="25.2" width="9.2" height="7" rx="1.6" fill="url(#${id}Batteri)" stroke="#15803d" stroke-width=".6"/>
      <rect x="26.6" y="27.4" width="1.3" height="2.6" rx=".4" fill="#15803d"/>
      <path d="M22.8 26.2 L20.2 29.4 L22 29.4 L21 31.4 L23.9 28 L22.1 28 Z" fill="#fef9c3"/>`}
    </svg>`;
  }

  let evAnsiktsNr = 0;
  function evChattAnsikte() { return '<span class="ev-chat-ansikte">' + evGubbe("evGubbeSvar" + (++evAnsiktsNr), true) + '</span>'; }

  function initChat() {
    const style = document.createElement("style");
    style.textContent = `
      .ev-chat-fab-wrap {
        position:fixed;bottom:24px;right:24px;z-index:9999;
        display:flex;flex-direction:column;align-items:center;gap:6px;
      }
      .ev-chat-fab-wrap,.ev-chat-panel,.ev-chat-panel button,.ev-chat-panel input{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;}
      .ev-chat-fab-label {
        background:linear-gradient(180deg,#14306b,#0a1a3f);border:1px solid rgba(110,231,183,.6);
        color:#eafff5;font-size:12px;font-weight:700;padding:4px 12px;margin-bottom:10px;
        border-radius:20px;white-space:nowrap;box-shadow:0 4px 14px rgba(3,10,30,.45);
        animation:ev-label-pulse 3s ease-in-out infinite;
      }
      body.ev-chat-open .ev-chat-fab-label{display:none;}
      @keyframes ev-label-pulse {
        0%,100%{transform:translateY(0)}
        50%{transform:translateY(-3px)}
      }
      .ev-chat-fab-ring {
        position:relative;display:flex;align-items:center;justify-content:center;
      }
      /* Gubben svävar: hela ringen (knapp, gnistor, halo) guppar mjukt så att man lägger märke
         till den utan att den blinkar. Ringen har ingen egen transform, så inget krockar med
         knappens hover-skala eller uppvakningen. */
      .ev-chat-fab-ring{animation:ev-gubbe-svav 3.4s ease-in-out infinite;will-change:transform;}
      @keyframes ev-gubbe-svav{0%,100%{transform:translateY(0);}50%{transform:translateY(-8px);}}
      @media (prefers-reduced-motion:reduce){.ev-chat-fab-ring{animation:none;}}
      /* Laddringen: ett ljus i grönt, cyan och blått som går runt klotet. Masken gör den till en ring. */
      .ev-chat-laddring{position:absolute;inset:-5px;border-radius:50%;pointer-events:none;z-index:0;
        background:conic-gradient(from 0deg,rgba(52,211,153,0) 0 18%,#34d399 42%,#22d3ee 62%,#60a5fa 80%,#fff 97%,rgba(255,255,255,0) 100%);
        -webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 4px),#000 calc(100% - 3px));mask:radial-gradient(farthest-side,transparent calc(100% - 4px),#000 calc(100% - 3px));
        animation:ev-laddring 3.6s linear infinite;}
      @keyframes ev-laddring{to{transform:rotate(360deg);}}
      .ev-chat-fab {
        width:68px;height:68px;border-radius:50%;padding:0;
        background:radial-gradient(circle at 32% 24%,#7dd3fc 0%,#2f7bf0 26%,#1b3fae 56%,#0a1846 100%);
        border:0;cursor:pointer;
        box-shadow:0 10px 24px rgba(10,30,90,.55),inset 0 -8px 14px rgba(3,9,34,.6),inset 0 3px 6px rgba(255,255,255,.45);
        display:flex;align-items:center;justify-content:center;
        transition:transform .18s cubic-bezier(.3,1.5,.5,1),box-shadow .18s;
        /* Ligger OVANFOR halon och ringarna nedan. Utan egen z-index maler de
           positionerade lagren over knappen och roboten bleks bort. */
        position:relative;z-index:1;
      }
      .ev-chat-fab svg{width:54px;height:64px;margin-top:-14px;flex:none;}
      .ev-chat-fab:focus-visible{outline:3px solid #fde68a;outline-offset:6px;}
      /* Gubben vinkar en stund, vilar och blinkar */
      .ev-bot-arm{transform-box:view-box;transform-origin:32px 28px;animation:ev-bot-vink 5.5s ease-in-out infinite;}
      @keyframes ev-bot-vink{0%,40%,100%{transform:rotate(0);}6%,20%,33%{transform:rotate(13deg);}13%,27%{transform:rotate(-9deg);}}
      .ev-bot-eye{animation:ev-bot-blink 4.6s linear infinite;}
      @keyframes ev-bot-blink{0%,94%,100%{transform:scaleY(1);}97%{transform:scaleY(.1);}}
      .ev-chat-svar .ev-bot-eye{animation:none;}
      @media (prefers-reduced-motion:reduce){.ev-chat-laddring,.ev-bot-arm,.ev-bot-eye,.ev-chat-fab-label,.ev-chat-panel .ev-chat-header-online,.ev-chat-panel .ev-chat-typing span{animation:none;}}
      /* 3D-illusionen: figuren vrider sig långsamt i perspektiv. Djupet i själva bilden
         kommer från glans och skuggning i SVG:n; vridningen gör att det läser som en kropp. */
      .ev-chat-fab{perspective:140px;}
      .ev-chat-fab svg{transform-origin:50% 60%;filter:drop-shadow(0 2px 1.5px rgba(8,20,60,.45)) drop-shadow(0 0 6px rgba(147,197,253,.35));animation:ev-gubbe-3d 6s ease-in-out infinite;}
      @keyframes ev-gubbe-3d{0%,100%{transform:rotateY(-16deg) rotateX(4deg);}50%{transform:rotateY(16deg) rotateX(-2deg) translateY(-1px);}}
      @media (prefers-reduced-motion:reduce){.ev-chat-fab svg{animation:none;}}
      .ev-chat-fab:hover{transform:scale(1.08);}.ev-chat-fab:active{transform:scale(.95);}

      /* ── Chatboten vaknar ────────────────────────────────────────────────
         Uppvakningen spelas EN gang nar sidan landat i appen (se vackChatboten).
         Halon fortsatter sedan andas tills chatten oppnats — hela poangen ar att
         hornet ska dra blicken till sig, inte att blinka till och forsvinna.
         Vagorna ar de enda <span class="ev-chat-wave"> i ringen och far sin fordrojning av en egen klass. */
      .ev-chat-halo {
        position:absolute;inset:-12px;border-radius:50%;pointer-events:none;z-index:0;
        background:radial-gradient(circle,rgba(59,130,246,.5) 0%,rgba(34,197,94,.18) 52%,transparent 72%);
        opacity:0;transition:opacity .4s ease;
      }
      .ev-chat-fab-wrap.ev-lockar .ev-chat-halo{opacity:1;animation:ev-halo-andas 3.2s ease-in-out infinite;}
      @keyframes ev-halo-andas {
        0%,100%{transform:scale(.9);opacity:.5;}
        50%{transform:scale(1.14);opacity:1;}
      }
      .ev-chat-wave {
        position:absolute;inset:0;border-radius:50%;pointer-events:none;z-index:0;
        border:2px solid rgba(96,165,250,.7);opacity:0;
      }
      .ev-chat-fab-wrap.ev-vaknar .ev-chat-wave{animation:ev-wave 1.5s cubic-bezier(.2,.7,.3,1);}
      .ev-chat-fab-wrap.ev-vaknar .ev-chat-wave.tva{animation-delay:.38s;border-color:rgba(74,222,128,.6);}
      .ev-chat-fab-wrap.ev-vaknar .ev-chat-wave.tre{animation-delay:.76s;border-color:rgba(251,191,36,.55);}
      @keyframes ev-wave {
        0%{transform:scale(.72);opacity:.95;}
        65%{opacity:.25;}
        100%{transform:scale(2.5);opacity:0;}
      }
      .ev-chat-fab-wrap.ev-vaknar .ev-chat-fab{animation:ev-bot-wake 1.15s cubic-bezier(.22,1,.36,1);}
      @keyframes ev-bot-wake {
        0%{transform:scale(.5) rotate(-16deg);}
        35%{transform:scale(1.2) rotate(9deg);}
        55%{transform:scale(.94) rotate(-6deg);}
        75%{transform:scale(1.07) rotate(3deg);}
        100%{transform:scale(1) rotate(0);}
      }
      /* Robotens egna delar: ogonen tands som en skarm som bootar, antennen gnistrar.
         transform-box:fill-box kravs — utan den raknas SVG-elementets origin fran
         hela ritytan och ogat flyger ivag i stallet for att blinka. */
      .ev-bot-eye{transform-box:fill-box;transform-origin:center;}
      .ev-chat-fab-wrap.ev-vaknar .ev-bot-eye{animation:ev-bot-eye-boot 1.3s ease-out;}
      @keyframes ev-bot-eye-boot {
        0%,26%{transform:scaleY(.08);fill:#475569;}
        42%{transform:scaleY(1);fill:#1e3a8a;}
        52%{transform:scaleY(.12);fill:#1e3a8a;}
        64%{transform:scaleY(1);fill:#1e3a8a;}
        100%{transform:scaleY(1);fill:#1e3a8a;}
      }
      .ev-chat-fab-wrap.ev-vaknar .ev-bot-antenna{animation:ev-bot-antenna-spark 1.5s ease-out;}
      @keyframes ev-bot-antenna-spark {
        0%{fill:#475569;}
        30%{fill:#fef08a;}
        45%{fill:#fbbf24;}
        60%{fill:#fff7ed;}
        100%{fill:#fbbf24;}
      }
      /* Halsningen. Pekhandelser slacks med flit: bubblan ska aldrig sta i vagen for
         knappen den pekar pa. */
      .ev-chat-hej {
        position:absolute;right:86px;bottom:10px;z-index:1;
        /* width:max-content KRAVS. Bubblan ar absolut placerad i .ev-chat-fab-wrap, som ar
           lika smal som knappen (~56 px) — utan egen bredd far den "shrink-to-fit" mot en
           yta som redan ar negativ efter right:70px, och raderar ut sig till en enda
           bokstav per rad. Uppmatt i skarmbild mot den riktiga sidan. */
        width:max-content;max-width:min(230px,calc(100vw - 120px));
        background:linear-gradient(145deg,rgba(17,40,110,.96),rgba(29,78,216,.92));
        border:1px solid rgba(147,197,253,.38);border-radius:15px 15px 4px 15px;
        color:#eaf2ff;font-size:13px;font-weight:600;line-height:1.4;
        padding:9px 12px;box-shadow:0 10px 30px rgba(0,0,0,.5);
        pointer-events:none;opacity:0;transform:translateX(12px) scale(.9);
        transform-origin:100% 100%;transition:opacity .32s ease,transform .32s cubic-bezier(.22,1,.36,1);
      }
      .ev-chat-fab-wrap.ev-hej .ev-chat-hej{opacity:1;transform:none;}
      @media (prefers-reduced-motion:reduce){
        .ev-chat-halo,.ev-chat-wave,.ev-chat-fab-wrap.ev-vaknar .ev-chat-fab,
        .ev-chat-fab-wrap.ev-vaknar .ev-bot-eye,.ev-chat-fab-wrap.ev-vaknar .ev-bot-antenna{
          animation:none!important;
        }
        .ev-chat-fab-wrap.ev-lockar .ev-chat-halo{opacity:.75;}
      }
      .ev-chat-panel {
        position:fixed;bottom:116px;right:24px;z-index:9998;
        width:400px;
        max-height:min(620px, calc(100vh - 150px));
        max-height:min(620px, calc(100dvh - 150px));
        background:#070f26;
        border:1px solid rgba(147,197,253,0.22);border-radius:22px;
        box-shadow:0 12px 60px rgba(0,0,0,.75),0 0 0 1px rgba(255,255,255,0.05) inset,0 1px 0 rgba(147,197,253,0.12) inset;
        display:none;flex-direction:column;overflow:hidden;
        animation:ev-panel-in .2s cubic-bezier(.22,1,.36,1);
      }
      /* Oppet/stangt bor i en klass pa body, inte i panelens inline style.
         Da kan FAB-regeln nedan uttrycka "expanderad OCH oppen" i ren CSS
         i stallet for att JS ska spegla tillstandet at den. */
      body.ev-chat-open .ev-chat-panel{display:flex;}
      @keyframes ev-panel-in{from{opacity:0;transform:translateY(12px) scale(.97)}to{opacity:1;transform:none}}
      /* Ribban skiftar färg i appens egen palett (djupblått → blått → cyan → grönt, samma
         toner som laddningstemat) i stället för att ligga still. Bandet är dubbelt så brett
         som rutan och panoreras — färgen vandrar, layouten står still, texten står stilla.
         ALLA toner är mörka med flit: rubriken är vit, och en ljus ton hade ätit läsbarheten. */
      .ev-chat-header {
        background:linear-gradient(110deg,
          rgba(9,20,48,0.96) 0%,rgba(17,40,110,0.94) 22%,rgba(29,78,216,0.9) 44%,
          rgba(14,116,144,0.88) 64%,rgba(6,95,70,0.9) 82%,rgba(17,40,110,0.94) 100%);
        background-size:220% 100%;
        animation:ev-chat-header-skift 16s ease-in-out infinite alternate;
        backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
        border-bottom:1px solid rgba(147,197,253,0.18);
        color:#fff;padding:12px 14px;
        display:flex;align-items:center;justify-content:space-between;
        flex-shrink:0;gap:8px;
      }
      @keyframes ev-chat-header-skift {
        0%{background-position:0% 50%;}
        100%{background-position:100% 50%;}
      }
      @media (prefers-reduced-motion:reduce){
        .ev-chat-header,.ev-chat-messages,.ev-chat-quick,.ev-chat-quick-btn,.ev-chat-input-row,.ev-chat-demobar,.ev-chat-disclaimer{
          animation:none;background-position:50% 50%;
        }
      }
      .ev-chat-header-title { display:flex;align-items:center;gap:11px;min-width:0; }
      .ev-chat-header-name { font-weight:800;font-size:16px;line-height:1.25; }
      /* Gubbens huvud i ett litet klot, i huvudet och vid varje svar */
      .ev-chat-ansikte{flex:none;display:flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:50%;
        background:radial-gradient(circle at 32% 24%,#7dd3fc,#2563eb 42%,#0a1846);box-shadow:0 0 0 2px rgba(110,231,183,.75),0 0 16px rgba(52,211,153,.45);}
      .ev-chat-ansikte svg{width:34px;height:32px;}
      .ev-chat-header-online {
        width:7px;height:7px;border-radius:50%;background:#22c55e;flex-shrink:0;
        box-shadow:0 0 6px rgba(34,197,94,0.8);
        animation:ev-pulse-green 2s ease-in-out infinite;
      }
      @keyframes ev-pulse-green{0%,100%{box-shadow:0 0 6px rgba(34,197,94,0.8)}50%{box-shadow:0 0 12px rgba(34,197,94,1)}}
      .ev-chat-header-sub { display:flex;align-items:center;gap:6px;margin-top:2px;font-size:12px;font-weight:500;color:#cfe3ff;white-space:nowrap; }
      .ev-chat-header-actions { display:flex;align-items:center;gap:6px; }
      .ev-chat-header-actions button {
        display:flex;align-items:center;justify-content:center;width:36px;height:36px;padding:0;line-height:0;cursor:pointer;
        border-radius:50%;color:#fff;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.2);transition:background .15s;
      }
      .ev-chat-header-actions button:hover { background:rgba(255,255,255,.24); }
      .ev-chat-panel button:focus-visible{outline:2px solid #fde68a;outline-offset:2px;}
      .ev-chat-header-expand svg { display:block;transition:transform .18s; }
      body.ev-chat-max .ev-chat-header-expand svg { transform:rotate(180deg); }
      /* Samtalet ligger i samma rymd som amneskartan: nebulosor i gront och lila och stilla stjarnor. */
      .ev-chat-messages {
        flex:1;overflow-y:auto;padding:16px 14px;
        display:flex;flex-direction:column;gap:14px;
        min-height:0;
        background:
          radial-gradient(1.3px 1.3px at 24px 38px,#fff,transparent),radial-gradient(1px 1px at 96px 92px,#cfe3ff,transparent),
          radial-gradient(1.4px 1.4px at 148px 22px,#fff,transparent),radial-gradient(1px 1px at 58px 136px,#a7f3d0,transparent),
          radial-gradient(70% 55% at 100% 0,rgba(124,58,237,.42),transparent),radial-gradient(75% 55% at 0 100%,rgba(16,150,120,.36),transparent),#0a1433;
        background-size:180px 160px,180px 160px,180px 160px,180px 160px,auto,auto,auto;
      }
      .ev-chat-messages>div{display:grid;grid-template-columns:minmax(0,1fr);animation:ev-chat-in .3s cubic-bezier(.2,.9,.3,1.2) backwards;}
      @keyframes ev-chat-in{from{opacity:0;transform:translateY(10px);}}
      /* Gubben star till vanster om sitt svar; det som hor till svaret ligger under bubblan */
      .ev-chat-messages>.ev-chat-svar{grid-template-columns:30px minmax(0,1fr);column-gap:9px;align-items:start;}
      .ev-chat-svar>*{grid-column:2;justify-self:start;}
      .ev-chat-svar>.ev-chat-ansikte{grid-column:1;width:30px;height:30px;box-shadow:0 0 0 1.5px rgba(110,231,183,.7);}.ev-chat-svar>.ev-chat-ansikte svg{width:23px;height:22px;}
      @media (prefers-reduced-motion:reduce){.ev-chat-messages>div{animation:none;}}
      .ev-chat-messages::-webkit-scrollbar { width:3px; }
      .ev-chat-messages::-webkit-scrollbar-track { background:transparent; }
      .ev-chat-messages::-webkit-scrollbar-thumb { background:rgba(147,197,253,0.2);border-radius:3px; }
      .ev-chat-bubble {
        max-width:100%;box-sizing:border-box;padding:11px 14px;border-radius:18px;
        font-size:14.5px;line-height:1.55;overflow-wrap:anywhere;
      }
      .ev-chat-bubble.bot {
        background:linear-gradient(160deg,rgba(34,58,118,.96),rgba(17,30,70,.96));
        border:1px solid rgba(147,197,253,.28);
        border-radius:5px 18px 18px 18px;color:#eef4ff;
        box-shadow:0 6px 16px rgba(2,6,22,.4),inset 0 1px 0 rgba(255,255,255,.1);
      }
      .ev-chat-bubble.bot strong { color:#a7f3d0; }
      .ev-chat-bubble.bot ul { margin:6px 0 2px 16px;padding:0;display:flex;flex-direction:column;gap:3px; }
      .ev-chat-bubble.bot li { list-style:disc; }
      .ev-chat-bubble.user {
        justify-self:end;max-width:84%;color:#fff;border-radius:18px 18px 5px 18px;
        background:linear-gradient(135deg,#1d4ed8,#0e7490);
        box-shadow:0 6px 16px rgba(14,80,160,.45),inset 0 1px 0 rgba(255,255,255,.25);
      }
      .ev-chat-tabell { overflow-x:auto;margin:8px 0;-webkit-overflow-scrolling:touch; }
      .ev-chat-tabell table { border-collapse:collapse;width:100%;font-size:.92em; }
      .ev-chat-tabell th,.ev-chat-tabell td { padding:6px 10px 6px 0;text-align:left;vertical-align:top;border-bottom:1px solid rgba(147,197,253,.18); }
      .ev-chat-tabell th { color:#93c5fd;font-weight:700; }
      .ev-chat-tabell tbody tr:last-child td { border-bottom:none; }
      .ev-chat-quick {
        padding:12px 14px;display:grid;grid-template-columns:1fr 1fr;gap:8px;flex-shrink:0;
        border-top:1px solid rgba(147,197,253,.16);background:#0a1433;
      }
      /* JS-styrt lage: satts nar samtalet borjat sa att snabbknapparna forsvinner.
         Egen klass i stallet for inline display, annars kan CSS-reglerna nedan
         (platsbrist i liggande lage, expanderat lage) aldrig ta over. */
      .ev-chat-quick.ev-chat-quick-off { display:none; }
      /* Snabbknapparna ser ut som bilradgivningens (.ca-chat-quick-btn i car-advice-chat.js):
         varje knapp bar sin egen ton ur paletten via --ton, och ikonen star i en egen rund
         bricka. Fyra likadana bla piller sa ingenting om vad de ledde till. */
      .ev-chat-quick-btn {
        --ton:167,139,250;
        display:flex;align-items:center;gap:9px;min-height:46px;
        background:linear-gradient(145deg,rgba(var(--ton),0.30),rgba(var(--ton),0.10));
        border:1px solid rgba(var(--ton),0.5);color:#fff;
        border-radius:14px;padding:6px 10px 6px 8px;font-size:13.5px;font-weight:700;
        cursor:pointer;white-space:nowrap;letter-spacing:.1px;
        box-shadow:0 3px 0 rgba(3,8,26,.7),inset 0 1px 0 rgba(255,255,255,.12);
        transition:transform .15s ease,box-shadow .15s ease,border-color .15s ease,background .15s ease;
      }
      .ev-chat-quick-btn .ev-chat-quick-ik {
        display:inline-flex;align-items:center;justify-content:center;
        width:31px;height:31px;border-radius:10px;flex-shrink:0;font-size:17px;
        background:rgba(var(--ton),0.3);
      }
      .ev-chat-quick-btn:hover {
        background:linear-gradient(145deg,rgba(var(--ton),0.34),rgba(var(--ton),0.16));
        border-color:rgba(var(--ton),0.75);color:#fff;
        transform:translateY(-1px);box-shadow:0 6px 16px -7px rgba(var(--ton),1);
      }
      .ev-chat-quick-btn:active { transform:translateY(0); }
      .ev-chat-quick-btn:focus-visible { outline:2px solid rgba(var(--ton),0.9);outline-offset:2px; }
      @media(prefers-reduced-motion:reduce){.ev-chat-quick-btn{transition:none;}
        .ev-chat-quick-btn:hover{transform:none;}}
      .ev-chat-demobar,.ev-chat-disclaimer,.ev-chat-input-row{background:#081029;flex-shrink:0;}
      .ev-chat-input-row {
        display:flex;gap:9px;padding:11px 14px 9px;flex-shrink:0;
        border-top:1px solid rgba(147,197,253,.16);
      }
      .ev-chat-input {
        flex:1;min-width:0;border:1.5px solid rgba(147,197,253,.42);border-radius:23px;
        padding:10px 17px;font-size:16px;outline:none;
        background:#101c40;color:#fff;transition:border-color .15s,box-shadow .15s;
      }
      .ev-chat-input::placeholder { color:#a3b6dc;opacity:1; }
      .ev-chat-input:focus { border-color:#34d399;box-shadow:0 0 0 3px rgba(52,211,153,.22); }
      .ev-chat-send {
        width:46px;height:46px;padding:0;border-radius:50%;
        background:linear-gradient(145deg,#10b981,#0891b2 55%,#2563eb);
        color:#fff;border:none;cursor:pointer;
        font-size:16px;display:flex;align-items:center;justify-content:center;
        flex-shrink:0;transition:all .15s;
        box-shadow:0 4px 14px rgba(16,150,170,.5),inset 0 1px 0 rgba(255,255,255,.35);
      }
      .ev-chat-send:hover { filter:brightness(1.12);transform:scale(1.06); }
      .ev-chat-foljd{min-height:36px;padding:6px 13px;font-size:13px;font-weight:600;text-align:left;color:#d1fae5;cursor:pointer;border-radius:18px;background:rgba(16,150,120,.24);border:1px solid rgba(110,231,183,.5);transition:background .15s;}
      .ev-chat-foljd:hover{background:rgba(16,150,120,.45);}
      .ev-chat-typing { display:flex;gap:4px;align-items:center;padding:4px 0; }
      .ev-chat-typing span {
        width:8px;height:8px;border-radius:50%;background:#6ee7b7;
        animation:ev-bounce .9s infinite;display:inline-block;
      }
      .ev-chat-typing span:nth-child(2) { animation-delay:.15s; }
      .ev-chat-typing span:nth-child(3) { animation-delay:.3s; }
      @keyframes ev-bounce { 0%,80%,100%{transform:translateY(0)} 40%{transform:translateY(-6px)} }
      .ev-chat-cursor{display:inline-block;width:2px;height:13px;background:#93c5fd;margin-left:2px;border-radius:1px;animation:ev-cursor-blink .55s steps(1) infinite;vertical-align:middle;}
      @keyframes ev-cursor-blink{0%,100%{opacity:1}50%{opacity:0}}
      .ev-chat-feedback{display:flex;gap:6px;margin-top:6px;padding-left:2px;align-items:center;}
      .ev-chat-thumb{background:none;border:1px solid rgba(147,197,253,.35);color:#cfe0fb;font-size:14px;min-height:32px;padding:2px 11px;border-radius:99px;cursor:pointer;transition:all .15s;line-height:1.5;}
      .ev-chat-thumb:hover{border-color:rgba(147,197,253,0.5);color:#93c5fd;}
      .ev-chat-thumb.voted{border-color:rgba(147,197,253,0.6);color:#93c5fd;background:rgba(147,197,253,0.08);}
      .ev-chat-retry{background:none;border:1px solid rgba(252,165,165,.6);color:#fecaca;font-size:13px;min-height:36px;font-weight:600;padding:4px 11px;border-radius:20px;cursor:pointer;margin-top:7px;display:inline-block;transition:all .15s;}
      .ev-chat-retry:hover{border-color:rgba(239,68,68,0.6);color:#ef4444;}
      @media(max-width:640px){
        /* Panelen ska vara ett kort i underkanten — inte ta over hela skarmen */
        .ev-chat-panel{
          width:auto;left:10px;right:10px;bottom:92px;border-radius:20px;
          max-height:min(500px, 66vh);
          max-height:min(500px, 66dvh);
        }
        .ev-chat-fab-wrap{right:12px;bottom:12px;gap:4px;}
        /* Bredvid knappen finns ingen plats kvar pa en telefon — halsningen far
           lagga sig ovanfor i stallet, med hela skarmbredden minus marginalerna. */
        .ev-chat-hej{right:0;bottom:112px;max-width:calc(100vw - 36px);white-space:normal;
          border-radius:15px 15px 15px 4px;transform:translateY(10px) scale(.92);transform-origin:100% 0;}
        .ev-chat-fab{width:58px;height:58px;}
        .ev-chat-fab svg{width:46px;height:54px;margin-top:-12px;}
        .ev-chat-fab-label{font-size:11.5px;padding:3px 10px;}
        .ev-chat-header{padding:9px 11px;}
        .ev-chat-header .ev-chat-ansikte{width:38px;height:38px;}.ev-chat-header .ev-chat-ansikte svg{width:29px;height:27px;}
        .ev-chat-header-name{font-size:15px;}
        .ev-chat-messages{padding:13px 11px;gap:12px;}
        .ev-chat-quick{padding:9px 11px;gap:7px;}
        .ev-chat-quick-btn{min-height:44px;font-size:13px;}
        .ev-chat-input-row{padding:9px 11px 8px;}
      }
      /* Liggande mobil: nastan ingen hojd kvar — hall panelen riktigt lag */
      @media(max-width:900px) and (max-height:480px){
        .ev-chat-panel{left:auto;right:84px;bottom:8px;width:min(520px, calc(100vw - 96px));max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px);}
        .ev-chat-header{padding:5px 11px;}.ev-chat-header .ev-chat-ansikte{width:32px;height:32px;}.ev-chat-header .ev-chat-ansikte svg{width:24px;height:23px;}
        .ev-chat-demobar{padding:5px 11px !important;}.ev-chat-input-row{padding:6px 11px 4px;}.ev-chat-input{padding:6px 15px;}.ev-chat-send{width:40px;height:40px;}
        .ev-chat-fab-wrap{right:14px;bottom:12px;}
        .ev-chat-quick{display:none;}
        /* Brasklappen krymps men doljs ALDRIG — snabbknapparna ovan ar en genvag och kan
           tas bort nar hojden tryter, en varning om att svaren kan vara fel kan inte. */
        .ev-chat-disclaimer{padding:2px 10px 5px !important;font-size:.62rem !important;}
        .ev-chat-fab-label{display:none;}
        /* Liggande telefon: knappen ar redan trang mot panelen, halsningen far stryka pa foten. */
        .ev-chat-hej{display:none;}
        .ev-chat-fab{width:48px;height:48px;}
        .ev-chat-fab svg{width:36px;height:42px;margin-top:-8px;}
      }
      /* Expanderat lage. Klassen sitter pa body sa att aven .ev-chat-fab-wrap gar att na,
         och sa att specificiteten (0,2,1) slar bade bas- och mediaregler ovan. */
      body.ev-chat-max .ev-chat-panel{
        width:min(560px, calc(100vw - 48px));
        max-height:calc(100vh - 120px);
        max-height:calc(100dvh - 150px);
      }
      /* Smal eller lag skarm: expanderat = helskarmsark, FAB:en i vagen doljs */
      @media(max-width:640px),(max-height:480px){
        body.ev-chat-max .ev-chat-panel{
          left:8px;right:8px;top:8px;bottom:8px;
          width:auto;max-height:none;border-radius:16px;
        }
        body.ev-chat-open.ev-chat-max .ev-chat-fab-wrap{display:none;}
        body.ev-chat-max .ev-chat-quick:not(.ev-chat-quick-off){display:grid;}
      }
    `;
    document.head.appendChild(style);

    const root = document.createElement("div");
    root.innerHTML = `
      <div class="ev-chat-fab-wrap">
        <span class="ev-chat-fab-label">✨ Fråga AI</span>
        <div class="ev-chat-fab-ring">
        <span class="ev-chat-laddring"></span>
        <button class="ev-chat-fab" id="ev-chat-fab" title="Fråga EV-assistenten" aria-label="Fråga EV-assistenten">
          ${evGubbe("evGubbeKnapp")}
        </button>
        <span class="ev-chat-halo"></span>
        <span class="ev-chat-wave"></span>
        <span class="ev-chat-wave tva"></span>
        <span class="ev-chat-wave tre"></span>
        </div>
        <div class="ev-chat-hej">👋 Hej! Jag kan laddning, räckvidd och priser — fråga mig!</div>
      </div>
      <div class="ev-chat-panel" id="ev-chat-panel">
        <div class="ev-chat-header">
          <div class="ev-chat-header-title">
            <span class="ev-chat-ansikte">${evGubbe("evGubbeTopp", true)}</span>
            <div>
              <div class="ev-chat-header-name">EV-Assistenten</div>
              <div class="ev-chat-header-sub"><span class="ev-chat-header-online"></span>AI · elbil och laddning</div>
            </div>
          </div>
          <div class="ev-chat-header-actions">
            <button class="ev-chat-header-clear" id="ev-chat-clear" title="Rensa chatten" aria-label="Rensa chatten"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg></button>
            <button class="ev-chat-header-expand" id="ev-chat-expand" title="Expandera chatten" aria-label="Expandera chatten" aria-expanded="false">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>
            </button>
            <button class="ev-chat-header-close" id="ev-chat-close" title="Stäng chatten" aria-label="Stäng chatten"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
          </div>
        </div>
        <div class="ev-chat-messages" id="ev-chat-messages"></div>
        <div class="ev-chat-quick" id="ev-chat-quick">
          <button class="ev-chat-quick-btn" style="--ton:167,139,250" data-q="Ge mig råd för att köpa elbil"><span class="ev-chat-quick-ik">🚗</span><span>Elbilsköp</span></button>
          <button class="ev-chat-quick-btn" style="--ton:56,189,248" data-q="Vilken elbil laddar snabbast med DC?"><span class="ev-chat-quick-ik">⚡</span><span>Snabbaste DC</span></button>
          <button class="ev-chat-quick-btn" style="--ton:52,211,153" data-q="Vilken elbil har längst räckvidd?"><span class="ev-chat-quick-ik">🛣️</span><span>Räckvidd</span></button>
          <button class="ev-chat-quick-btn" style="--ton:251,191,36" data-q="Var laddar jag billigast?"><span class="ev-chat-quick-ik">💰</span><span>Billigast</span></button>
        </div>
        <div class="ev-chat-demobar" id="ev-chat-demobar" style="display:none;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 8px;padding:9px 14px;font-size:12.5px;color:#cfe0fb;border-top:1px solid rgba(147,197,253,.16);">
          <span id="ev-chat-demoinfo">Demoläge · <b><span id="ev-chat-demoleft">30</span> gratis frågor kvar</b></span>
          <button id="ev-chat-subbtn" type="button" style="background:rgba(59,130,246,.22);border:1px solid rgba(147,197,253,.45);color:#dbeafe;border-radius:99px;min-height:32px;padding:4px 12px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;">💳 Info &amp; prenumeration</button>
        </div>
        <div class="ev-chat-input-row">
          <input class="ev-chat-input" id="ev-chat-input" type="text" placeholder="Skriv en fråga…" autocomplete="off" />
          <button class="ev-chat-send" id="ev-chat-send" title="Skicka" aria-label="Skicka frågan">
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19.500V5M5.5 11.500L12 5l6.5 6.5"/></svg>
          </button>
        </div>
        <!-- Samma brasklapp som bilrådgivningens chatt (ca-chat-disclaimer i
             car-advice-chat.js), ordagrant och på samma plats: sist i panelen, under
             inmatningsraden. Den här chatten svarar om räckvidd, laddeffekter och priser
             — siffror en läsare lätt tar för verifierade. Färgerna följer elbilsappens
             egen palett i stället för bilrådgivningens lila. -->
        <div class="ev-chat-disclaimer" style="padding:0 14px 10px;font-size:11.5px;text-align:center;color:#a9bbdf;line-height:1.3">
          AI-svar kan innehålla fel — dubbelkolla viktiga fakta.
        </div>
      </div>
    `;
    document.body.appendChild(root);

    chatAppendBot("Undrar du vilken elbil du bör köpa? 🚗 Jag kan ge dig tips! Välj ett ämne nedan eller ställ en egen fråga.", false);

    if (chatHistory.length > 0) {
      document.getElementById("ev-chat-quick").classList.add("ev-chat-quick-off");
      chatHistory.forEach(function(m) {
        if (m.role === "user") chatAppendUser(m.content);
        else if (m.role === "assistant") chatAppendBot(m.content, false);
      });
    }

    document.getElementById("ev-chat-fab").addEventListener("click", chatToggle);
    document.getElementById("ev-chat-close").addEventListener("click", chatToggle);
    document.getElementById("ev-chat-expand").addEventListener("click", chatToggleExpanded);
    document.getElementById("ev-chat-send").addEventListener("click", chatSend);
    document.getElementById("ev-chat-input").addEventListener("keydown", e => { if (e.key === "Enter") chatSend(); });
    document.getElementById("ev-chat-clear").addEventListener("click", chatClear);
    document.querySelectorAll(".ev-chat-quick-btn").forEach(btn =>
      btn.addEventListener("click", () => chatSendMessage(btn.dataset.q))
    );

    document.body.classList.toggle("ev-chat-max", evChatExpanded);
    chatUpdateExpandBtn();

    // Info & prenumeration-knappen: statiskt kort, ingen AI/backend, alltid gratis
    var subBtn = document.getElementById("ev-chat-subbtn");
    if (subBtn) subBtn.addEventListener("click", evShowSubscriptionInfo);

    // Visa demoräknaren för utloggade + verifiera ev. inloggning mot servern
    evUpdateChatDemoUI();
    evVerifyLogin();

    // Inloggning via CarAdvice-popupen (samma konto som övriga tjänster)
    window.addEventListener("message", function(ev) {
      if (!ev.data || !ev.data.type) return;
      if (ev.data.type === "CA_LOGIN" || ev.data.type === "CA_SUBSCRIBED") {
        if (ev.data.token)  localStorage.setItem("ca_token", ev.data.token);
        if (ev.data.email)  localStorage.setItem("ca_email", ev.data.email);
        if (ev.data.status) localStorage.setItem("ca_status", ev.data.status);
        evAuthValid = null; evVerifyLogin();
      }
      if (ev.data.type === "CA_LOGOUT") {
        localStorage.removeItem("ca_token"); localStorage.removeItem("ca_email"); localStorage.removeItem("ca_status");
        evAuthValid = false; evUpdateChatDemoUI();
      }
    });

    // Tillbaka från Stripe-kassan utan att CA_SUBSCRIBED kom fram (kopplingen till popupen
    // bryts på vägen via Stripe; på mobilen är den en egen flik): fråga servern igen när
    // fliken blir synlig, så att demospärren släpper utan omladdning.
    document.addEventListener("visibilitychange", function() {
      if (document.visibilityState === "visible" && localStorage.getItem("ca_token")
          && localStorage.getItem("ca_status") !== "active") { evAuthValid = null; evVerifyLogin(); }
    });
  }

  function chatIsOpen() {
    return document.body.classList.contains("ev-chat-open");
  }

  function chatSetOpen(open) {
    document.body.classList.toggle("ev-chat-open", open);
    // Lockropet har gjort sitt i samma stund chatten öppnas — en halo som fortsätter
    // pulsa bakom en öppen panel är bara brus.
    if (open) { evChatVackt = true; evLugnaChatbot(); }
    if (open) document.getElementById("ev-chat-input").focus();
  }

  function chatToggle() {
    chatSetOpen(!chatIsOpen());
  }

  function chatUpdateExpandBtn() {
    const btn = document.getElementById("ev-chat-expand");
    if (!btn) return;
    const lbl = evChatExpanded ? "Minska chatten" : "Expandera chatten";
    btn.title = lbl;
    btn.setAttribute("aria-label", lbl);
    btn.setAttribute("aria-expanded", evChatExpanded ? "true" : "false");
  }

  function chatToggleExpanded() {
    evChatExpanded = !evChatExpanded;
    try { localStorage.setItem("ev-chat-max", evChatExpanded ? "1" : "0"); } catch(e) {}
    document.body.classList.toggle("ev-chat-max", evChatExpanded);
    chatUpdateExpandBtn();
    const msgs = document.getElementById("ev-chat-messages");
    if (msgs) msgs.scrollTop = msgs.scrollHeight;
  }

  /**
   * Assistentens text som HTML: fetstil, punktlistor och tabeller.
   *
   * Raderna läses en i taget, så att varje lista och tabell blir ett eget block. Förut hamnade all
   * text mellan första och sista punkten i samma lista, och en tabell visades som råa streck.
   */
  function chatMarkdown(text) {
    const rader = text
      .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
      .replace(/\*\*(.+?)\*\*/g,"<strong>$1</strong>")
      .replace(/\*(?!\s)(.+?)\*/g,"<em>$1</em>")
      .split(/\r?\n/);
    const punkt = r => r.match(/^\s*(?:[-•*]|\d+\.)\s+(.+)$/);
    const tabellrad = r => /^\s*\|.*\|\s*$/.test(r || "");
    const streck = r => /^\s*\|[\s:|-]+\|\s*$/.test(r || "");
    const celler = r => r.trim().slice(1, -1).split("|").map(c => c.trim());
    const tom = r => !r.trim();

    const block = [];
    let stycke = [];
    const avsluta = () => { if (stycke.length) block.push(stycke.join("<br>")); stycke = []; };
    for (let i = 0; i < rader.length;) {
      if (tabellrad(rader[i]) && streck(rader[i + 1])) {
        avsluta();
        const rubriker = celler(rader[i]);
        let kropp = "";
        for (i += 2; i < rader.length && tabellrad(rader[i]); i++) {
          kropp += "<tr>" + celler(rader[i]).map(c => "<td>" + c + "</td>").join("") + "</tr>";
        }
        block.push('<div class="ev-chat-tabell"><table><thead><tr>' + rubriker.map(c => "<th>" + c + "</th>").join("")
          + "</tr></thead><tbody>" + kropp + "</tbody></table></div>");
      } else if (punkt(rader[i])) {
        avsluta();
        let lista = "";
        while (i < rader.length && (punkt(rader[i]) || (tom(rader[i]) && rader[i + 1] && punkt(rader[i + 1])))) {
          if (!tom(rader[i])) lista += "<li>" + punkt(rader[i])[1] + "</li>";
          i++;
        }
        block.push("<ul>" + lista + "</ul>");
      } else {
        if (tom(rader[i])) avsluta(); else stycke.push(rader[i]);
        i++;
      }
    }
    avsluta();
    // Ett tomrum mellan två textstycken. Listor och tabeller har egen luft.
    return block.map((b, i) => (i && !/^<(ul|div)/.test(b) && !/^<(ul|div)/.test(block[i - 1]) ? "<br><br>" : "") + b).join("");
  }

  function chatAppendBot(text, animate) {
    const msgs = document.getElementById("ev-chat-messages");
    const outer = document.createElement("div");
    const bubble = document.createElement("div");
    bubble.className = "ev-chat-bubble bot";
    outer.className = "ev-chat-svar";
    outer.innerHTML = evChattAnsikte();
    outer.appendChild(bubble);
    msgs.appendChild(outer);
    msgs.scrollTop = msgs.scrollHeight;
    if (animate !== false && text.length > 0) {
      let i = 0;
      const speed = Math.max(6, Math.min(20, 2600 / text.length));
      (function tick() {
        i += 3;
        if (i >= text.length) {
          bubble.innerHTML = chatMarkdown(text);
          evAddFeedback(outer);
          msgs.scrollTop = msgs.scrollHeight;
        } else {
          bubble.textContent = text.slice(0, i);
          const cur = document.createElement("span");
          cur.className = "ev-chat-cursor";
          bubble.appendChild(cur);
          msgs.scrollTop = msgs.scrollHeight;
          setTimeout(tick, speed);
        }
      })();
    } else {
      bubble.innerHTML = chatMarkdown(text);
      if (animate !== false) evAddFeedback(outer);
    }
    return outer;
  }

  function evAddFeedback(outer) {
    const fb = document.createElement("div");
    fb.className = "ev-chat-feedback";
    fb.innerHTML = '<button class="ev-chat-thumb">👍</button><button class="ev-chat-thumb">👎</button>';
    fb.querySelectorAll(".ev-chat-thumb").forEach(function(btn) {
      btn.addEventListener("click", function() {
        fb.querySelectorAll(".ev-chat-thumb").forEach(function(b) { b.classList.remove("voted"); });
        btn.classList.add("voted");
        setTimeout(function() { fb.innerHTML = '<span style="font-size:12.5px;color:#cfe0fb">Tack!</span>'; }, 350);
      });
    });
    outer.appendChild(fb);
  }

  /**
   * Färdiga svar till chatboten (2026-12-22). AI:n räknade fel på hur ofta man laddar, blandade officiell och
   * verklig räckvidd på vintern och svarade med en bil på frågan om snabbaste laddaren. Här räknar appen med samma
   * funktioner som vyerna, och prompten säger åt AI:n att återge raderna.
   *
   * @param laddare laddarna i närheten, som laddForslag får dem
   */
  function evChattFakta(bil, laddare, milPerAr) {
    const plats = function (s) {
      const o = String(s.operator || '').replace(/\s*\([^)]*\)/g, '').trim();
      return s.name + (o && !s.name.toLowerCase().includes(o.toLowerCase()) ? ' (' + o + ')' : '');
    };
    const r = bil ? evRackvidd(bil, [bil], 100, 'sommar', milPerAr) : null, ut = [], tal = function (n) { return n.toLocaleString('sv-SE', { maximumFractionDigits: 1 }); };
    if (r) {
      const ofta = function (mil) {
        const d = evRackvidd(bil, [bil], 100, 'sommar', mil).dagar;
        return tal(mil) + ' mil om året: ' + (d < 1.5 ? 'varje dag' : d < 2.5 ? 'varannan dag' : 'ungefär var ' + Math.round(d) + ':e dag') + ', cirka ' + Math.round(365 / d) + ' laddningar om året';
      };
      ut.push('Verklig räckvidd med fullt batteri: ' + r.full + ' mil');
      ut.push('Vinterräckvidd med fullt batteri: ' + Math.round(bil.rangeKm / 10 * 0.85 * 0.6) + ' till ' + Math.round(bil.rangeKm / 10 * 0.85 * 0.8) + ' mil');
      ut.push('Så ofta behöver bilen laddas, från 20 till 80 %: ' + (milPerAr > 0 ? 'vald körsträcka ' + ofta(milPerAr) + '. Andra körsträckor: ' : '')
        + [1000, 1200, 1500, 2000, 3000].filter(function (m) { return m !== milPerAr; }).map(ofta).join('; '));
    }
    if (bil && bil.batteryKwh > 0) ut.push('Från 20 till 80 % laddas 60 % av batteriet: ' + tal(bil.batteryKwh * 0.6) + ' kWh');
    const tar = bil && bil.maxDcKw > 0 ? bil.maxDcKw : Infinity;
    const dc = (laddare || []).filter(function (s) { return String(s.connectorType || '').includes('DC'); }).map(function (s) {
      const kw = Math.max(s.stationKw || 0, s.maxEffKw || 0), pris = tolkaLaddpris(s.chargepricePerKwh || s.usageCost).krPerKwh || null;
      const ab = abonnemangFor(s), abKr = ab ? tolkaLaddpris(ab.pris).krPerKwh : null;
      return { s: s, kw: kw, far: Math.min(kw, tar), pris: pris, ab: abKr > 0 && (!pris || abKr < pris) ? abKr : null, lagst: Math.min(pris || Infinity, abKr > 0 ? abKr : Infinity) };
    }).filter(function (x) { return x.kw > 0; });
    // Bilens gräns gör ofta flera laddare lika snabba. Då vinner den billigaste, sedan den närmaste.
    dc.sort(function (a, b) { return b.far - a.far || (a.lagst === b.lagst ? 0 : a.lagst - b.lagst) || a.s.distanceKm - b.s.distanceKm; });
    if (dc.length) {
      const b = dc[0], tid = bil ? dcLaddtidMin(bil.batteryKwh, 20, 80, bil.maxDcKw, b.kw) : null, kr = function (n) { return n.toFixed(2).replace('.', ',') + ' kr/kWh'; };
      const lika = dc.filter(function (x) { return x.far === b.far && x.s.name !== b.s.name; }).length;
      ut.push('Snabbaste laddaren i närheten' + (bil ? ' för bilen' : '') + ': ' + plats(b.s) + (b.s.distanceKm != null ? ', ' + b.s.distanceKm.toFixed(1).replace('.', ',') + ' km bort' : '') + ', ' + Math.round(b.kw) + ' kW'
        + (bil && tar < b.kw ? ' (bilen tar emot högst ' + tal(tar) + ' kW)' : '') + (tid ? ', 20 till 80 % på ' + evTid(tid.min) : '')
        + (b.pris ? ', ' + kr(b.pris) : '') + (b.ab ? ', med medlemskap ' + kr(b.ab) : '')
        + (lika ? '. ' + (lika === 1 ? 'En annan laddare är' : lika + ' andra laddare är') + ' lika snabb' + (lika === 1 ? '' : 'a') + (bil ? ' för bilen' : '') + ', men den här är billigast eller närmast' : ''));
    }
    // Varje laddare med pris, så att en fråga om en viss plats inte besvaras med en annan plats siffror.
    const kwh = bil && bil.batteryKwh > 0 ? bil.batteryKwh * 0.6 : null;
    const rader = (laddare || []).slice().sort(function (a, b) { return a.distanceKm - b.distanceKm; }).map(function (s) {
      const p = tolkaLaddpris(s.chargepricePerKwh || s.usageCost).krPerKwh, snabb = String(s.connectorType || '').includes('DC'), kw = Math.max(s.stationKw || 0, s.maxEffKw || 0);
      if (!(p > 0) || !(kw > 0)) return null;
      const t = !kwh ? null : snabb ? (dcLaddtidMin(bil.batteryKwh, 20, 80, bil.maxDcKw, kw) || {}).min : Math.round(kwh / Math.min(kw, bil.maxAcKw || 11) * 60);
      return plats(s) + ', ' + (snabb ? 'snabbladdare' : 'vanlig laddare') + ' ' + Math.round(kw) + ' kW, ' + p.toFixed(2).replace('.', ',') + ' kr/kWh'
        + (kwh ? ', 20 till 80 % kostar ' + Math.round(kwh * p) + ' kr' + (t ? ' och tar ' + evTid(t) : '') : '');
    }).filter(Boolean);
    if (rader.length) ut.push('Laddare i närheten, närmast först: ' + rader.slice(0, 15).join('; '));
    return ut;
  }

  function buildStationContext() {
    const d = state.lastData;
    const car = state.carIndex !== null ? state.cars[state.carIndex] : null;
    const battery = car?.batteryKwh ?? null;
    const contextParts = [];

    // Selected car specs
    if (car) {
      const specParts = ["Vald bil: " + car.name];
      if (battery) specParts.push("batteri " + battery + " kWh");
      if (car.rangeKm) specParts.push("WLTP " + car.rangeKm + " km (~" + Math.round(car.rangeKm * 0.85) + " km verklig)");
      if (car.maxDcKw) specParts.push("DC max " + car.maxDcKw + " kW");
      if (car.maxAcKw) specParts.push("AC max " + car.maxAcKw + " kW");
      if (car.priceKr) specParts.push("pris ~" + Math.round(car.priceKr / 1000) + " 000 kr");
      contextParts.push(specParts.join(" · "));
    }

    const milFalt = document.getElementById("ev-daily-mil"), nara = state.publikaLaddare;
    const fakta = evChattFakta(car, d && d.kandidater && d.kandidater.length ? d.kandidater : d && d.stations && d.stations.length ? d.stations : nara && nara.laddare, milFalt ? parseFloat(milFalt.value) || 0 : 0);
    if (fakta.length) contextParts.push("FÄRDIGA SVAR (uträknade av appen):\n- " + fakta.join("\n- "));

    // Charging time calculator
    const calc = state.lastCalc;
    if (calc) {
      let calcStr = "Laddtidskalkylator: " + calc.carName + " · " + calc.fromPct + "% → " + calc.toPct + "% (" + calc.kwhCharge + " kWh) · " + calc.effKw + " kW toppeffekt · tid " + calc.timeStr + " för just " + calc.fromPct + "→" + calc.toPct + " % (räknat med att effekten sjunker över 80 %"
        + (calc.tidTill80 ? "; till 80 % ~" + calc.tidTill80 : "") + ")";
      if (calc.cost != null) calcStr += " · kostnad ~" + calc.cost + " kr" + (calc.prisSnitt ? " (räknat på svenskt snittpris, laddarens pris okänt)" : "");
      if (calc.rangeAdded) calcStr += " · räckvidd tillkommer ~" + calc.rangeAdded + " km";
      if (calc.stationName) calcStr += " · vid station: " + calc.stationName;
      contextParts.push(calcStr);
    }

    // Elprisläget, samma siffror som elprisremsan. Med även utan vald bil eller sökning:
    // "vad kostar elen nu?" behöver ingen bil.
    const elpris = elprisKontext();
    if (elpris) contextParts.push(elpris);

    // Carousel facts (top 3 per category from car database)
    if (state.cars.length > 0) {
      const allValid = state.cars.filter(c => c.priceKr > 0 && c.rangeKm > 0);
      const topDc = state.cars.filter(c => c.maxDcKw > 0 && c.priceKr > 0).sort((a, b) => b.maxDcKw - a.maxDcKw).slice(0, 3);
      const topRange = allValid.sort((a, b) => b.rangeKm - a.rangeKm).slice(0, 3);
      if (topDc.length) contextParts.push("Bilar som tar emot högst effekt (topp 3, bilar och inte laddare): " + topDc.map(c => c.name + " " + c.maxDcKw + " kW").join(", "));
      if (topRange.length) contextParts.push("Längst räckvidd (topp 3): " + topRange.map(c => c.name + " " + c.rangeKm + " km").join(", "));
    }

    const r = state.lastRoute;
    if (r) {
      contextParts.push("--- PLANERAD RUTT ---");
      const durStr = r.durationMin ? " (~" + Math.floor(r.durationMin / 60) + " tim " + (r.durationMin % 60) + " min körtid)" : "";
      contextParts.push("Från: " + r.startDisplay + " → Till: " + r.destination + " · " + r.distanceKm + " km" + durStr + " · Bil: " + r.carName);
      const behov = evRuttBehov(r, state.cars);
      if (behov) contextParts.push("Åtgång: ~" + behov.atgang + " % av batteriet till " + (r.stopsNeeded === 0 ? "målet" : "första stoppet") + " (" + behov.km + " km). Ha minst " + behov.start + " % vid start.");
      if (r.stopsNeeded === 0) {
        contextParts.push("Bilen klarar sträckan utan laddningsstopp.");
      } else {
        contextParts.push("Antal laddningsstopp längs rutten: " + r.stopsNeeded);
        r.stops.forEach(function(stop, i) {
          const s = stop.station;
          const price = evStoppPris(s) || "okänt pris";
          contextParts.push("Stopp " + (i+1) + ": " + s.name + " · " + Math.round(s.maxEffKw) + " kW " + s.connectorType + " · " + price + " · " + stop.distanceFromStartKm + " km från start");
        });
      }
      const h = r.returnTrip;
      if (h) {
        contextParts.push("TUR OCH RETUR. Framme med ~" + r.arrivalPct + " % kvar. Hemvägen " + Math.round(h.totalDistanceKm) + " km: "
          + (h.stopsNeeded ? h.stopsNeeded + " laddningsstopp. " + (h.fullChargeEnough ? "Laddar man fullt vid destinationen behövs inget stopp på hemvägen." : "Även med fullt batteri från destinationen behövs laddning på vägen.") : "klaras utan laddning, hemma med ~" + h.arrivalPct + " % kvar."));
        h.stops.forEach(function (stop, i) {
          const s = stop.station;
          contextParts.push("Hemvägen stopp " + (i + 1) + ": " + s.name + " · " + Math.round(s.maxEffKw) + " kW " + s.connectorType + " · " + (evStoppPris(s) || "okänt pris") + " · " + stop.distanceFromStartKm + " km från " + r.destination);
        });
      }
    }

    if (!d || !d.stations || d.stations.length === 0) {
      return contextParts.length ? contextParts.join("\n") : null;
    }
    contextParts.push("--- LADDSTATIONER (" + (state.city || "din position") + ") ---");
    contextParts.push("Bil i sökning: " + d.carName);
    if (battery) {
      contextParts.push("Hemmaladdning (billigaste): ~1,50–3,50 kr/kWh · full laddning ~" + Math.round(battery * 1.5) + "–" + Math.round(battery * 3.5) + " kr");
    }
    const stationsSorted = d.stations.slice(0, 5).map(function(s) {
      const raw = s.chargepricePerKwh || s.usageCost || "";
      return Object.assign({}, s, { priceKr: tolkaLaddpris(raw).krPerKwh });
    });
    stationsSorted.forEach(function(s, i) {
      const priceStr = s.chargepricePerKwh || s.usageCost || "okänt pris";
      const fullCost = (battery && s.priceKr) ? " · full laddning ~" + Math.round(battery * s.priceKr) + " kr" : "";
      contextParts.push((i+1) + ". " + s.name + " — " + s.distanceKm.toFixed(1) + " km — " + Math.round(s.maxEffKw) + " kW " + s.connectorType + " — " + priceStr + fullCost);
    });
    const cheapest = stationsSorted.filter(s => s.priceKr).sort((a, b) => a.priceKr - b.priceKr)[0];
    if (cheapest) contextParts.push("Billigaste publik station: " + cheapest.name + " (" + (cheapest.chargepricePerKwh || cheapest.usageCost) + ", " + cheapest.distanceKm.toFixed(1) + " km bort)");
    const rek = evRekommendation(d, state.carIndex !== null ? state.cars[state.carIndex] : null) || d.recommendation;
    if (rek) contextParts.push("Rekommendation som visas: " + rek);
    if (state.vardeFakta || d.carFact) contextParts.push("Faktaruta visad: " + (state.vardeFakta || d.carFact));

    return contextParts.join("\n");
  }

  function saveChatHistory() {
    try { localStorage.setItem("ev-chat", JSON.stringify(chatHistory.slice(-20))); } catch(e) {}
  }

  function chatClear() {
    chatHistory = [];
    try { localStorage.removeItem("ev-chat"); } catch(e) {}
    const msgs = document.getElementById("ev-chat-messages");
    msgs.innerHTML = "";
    document.getElementById("ev-chat-quick").classList.remove("ev-chat-quick-off");
    chatAppendBot("Undrar du vilken elbil du bör köpa? 🚗 Jag kan ge dig tips! Välj ett ämne nedan eller ställ en egen fråga.", false);
  }

  function chatAppendUser(text) {
    const msgs = document.getElementById("ev-chat-messages");
    const div = document.createElement("div");
    div.innerHTML = `<div class="ev-chat-bubble user">${String(text).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")}</div>`;
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
  }

  function chatSend() {
    const input = document.getElementById("ev-chat-input");
    const msg = input.value.trim();
    if (!msg) return;
    input.value = "";
    chatSendMessage(msg);
  }

  function evAddFollowupChips(text, outer) {
    const lower = text.toLowerCase();
    let chips = [];
    if (/räckvidd|km|wltp/.test(lower))        chips.push("Vilken elbil har längst räckvidd?", "Räcker det för pendling?");
    else if (/ladda|laddning|kw/.test(lower))   chips.push("Hur fort laddar den?", "Var hittar jag snabbladdare?");
    else if (/pris|kr|budget|köpa/.test(lower)) chips.push("Finns billigare alternativ?", "Ny eller begagnad?");
    else if (/tesla/.test(lower))               chips.push("Tesla vs Kia EV6?", "Har Tesla supercharger i Sverige?");
    else if (/kia|hyundai|ioniq/.test(lower))   chips.push("Jämför med Tesla?", "Vilken räckvidd har den?");
    if (/driftkostnad|kostnad|el per mil/.test(lower) && chips.length < 2) chips.push("Vad kostar det per mil?");
    if (/motor|prestanda|acceleration/.test(lower) && chips.length < 2)    chips.push("Vilken elbil är snabbast?");
    if (chips.length === 0) chips = ["Vilken elbil passar mig?", "Vad kostar laddning per månad?"];
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;";
    chips.slice(0, 3).forEach(function(chip) {
      const btn = document.createElement("button");
      btn.textContent = chip;
      btn.className = "ev-chat-foljd";
      btn.onclick = function() { wrap.remove(); document.getElementById("ev-chat-input").value = chip; chatSend(); };
      wrap.appendChild(btn);
    });
    outer.appendChild(wrap);
  }

  async function chatSendMessage(message, opts) {
    opts = opts || {};
    // Demospärr: alla utan prenumeration får EV_DEMO_MAX frågor i timmen. opts.free = prenumerationsknappen
    // (alltid gratis), opts.retry = omförsök (ska inte dra en till).
    if (!opts.free && !opts.retry && !evHasUnlimited() && evDemoRemaining() <= 0) {
      document.getElementById("ev-chat-quick").classList.add("ev-chat-quick-off");
      var gate = chatAppendBot("Du har använt dina " + EV_DEMO_MAX + " gratis frågor den här timmen. Vänta en stund, eller prenumerera för obegränsat — klicka på Info & prenumeration nedan för att läsa mer.", false);
      var lb = document.createElement("button");
      lb.className = "ev-chat-retry"; lb.textContent = "💳 Prenumerera";
      lb.onclick = evOpenSubscribePopup; gate.appendChild(lb);
      evUpdateChatDemoUI();
      return;
    }
    if (!opts.free && !opts.retry && !evHasUnlimited()) evConsumeDemo();
    document.getElementById("ev-chat-quick").classList.add("ev-chat-quick-off");
    chatAppendUser(message);
    chatHistory.push({ role: "user", content: message });
    saveChatHistory();

    const msgsEl = document.getElementById("ev-chat-messages");
    const typingDiv = document.createElement("div");
    typingDiv.className = "ev-chat-svar";
    typingDiv.innerHTML = evChattAnsikte() + `<div class="ev-chat-bubble bot"><div class="ev-chat-typing"><span></span><span></span><span></span></div></div>`;
    msgsEl.appendChild(typingDiv);
    msgsEl.scrollTop = msgsEl.scrollHeight;

    const context = buildStationContext();
    const limited = chatHistory.slice(-10);

    let resp;
    try {
      resp = await fetch(`${API}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: limited, context: context })
      });
    } catch (_) {
      typingDiv.remove();
      const errDiv = chatAppendBot("Kunde inte nå assistenten — kontrollera anslutningen.", false);
      const btn = document.createElement("button"); btn.className = "ev-chat-retry"; btn.textContent = "↺ Försök igen";
      btn.onclick = function() { errDiv.remove(); chatHistory.pop(); saveChatHistory(); chatSendMessage(message, {retry:true}); };
      errDiv.appendChild(btn);
      return;
    }

    typingDiv.remove();

    if (resp.status === 429) {
      chatAppendBot("Du har ställt för många frågor — vänta en minut och försök igen.", false);
      return;
    }
    if (!resp.ok) {
      const errDiv = chatAppendBot("Något gick fel (fel " + resp.status + ").", false);
      const btn = document.createElement("button"); btn.className = "ev-chat-retry"; btn.textContent = "↺ Försök igen";
      btn.onclick = function() { errDiv.remove(); chatHistory.pop(); saveChatHistory(); chatSendMessage(message, {retry:true}); };
      errDiv.appendChild(btn);
      return;
    }

    // Fallback for browsers without streaming support
    if (!resp.body || typeof resp.body.getReader !== "function") {
      try {
        const fb = await fetch(`${API}/api/chat`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: limited, context: context })
        });
        const fbData = await fb.json();
        const fbReply = fbData.reply || fbData.error || "Inget svar.";
        chatHistory.push({ role: "assistant", content: fbReply });
        saveChatHistory();
        const fbOuter = chatAppendBot(fbReply, true);
        evAddFollowupChips(fbReply, fbOuter);
      } catch (_) { chatAppendBot("Kunde inte nå assistenten.", false); }
      return;
    }

    // Streaming bubble
    const outer = document.createElement("div");
    outer.className = "ev-chat-svar";
    outer.innerHTML = evChattAnsikte();
    const bubble = document.createElement("div");
    bubble.className = "ev-chat-bubble bot";
    outer.appendChild(bubble);
    msgsEl.appendChild(outer);

    let fullText = "";
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const data = trimmed.slice(5).trim();
          if (data === "[DONE]") break;
          try {
            const token = JSON.parse(data);
            if (token.startsWith("[ERR]")) throw new Error(token.slice(5));
            fullText += token;
            bubble.textContent = fullText;
            msgsEl.scrollTop = msgsEl.scrollHeight;
          } catch (parseErr) {
            if (parseErr.message && !parseErr.message.startsWith("JSON")) throw parseErr;
          }
        }
      }
    } catch (streamErr) {
      if (!fullText) {
        outer.remove();
        const errDiv = chatAppendBot(streamErr.message || "Kunde inte nå assistenten.", false);
        const btn = document.createElement("button"); btn.className = "ev-chat-retry"; btn.textContent = "↺ Försök igen";
        btn.onclick = function() { errDiv.remove(); chatHistory.pop(); saveChatHistory(); chatSendMessage(message, {retry:true}); };
        errDiv.appendChild(btn);
        return;
      }
    }

    bubble.innerHTML = chatMarkdown(fullText);
    evAddFeedback(outer);
    evAddFollowupChips(fullText, outer);
    msgsEl.scrollTop = msgsEl.scrollHeight;

    chatHistory.push({ role: "assistant", content: fullText });
    saveChatHistory();
  }

  window.evCalcUpdate = function evCalcUpdate() {
    if (state.carIndex === null || !state.cars.length) return;
    const car = state.cars[state.carIndex];
    const fromEl   = document.getElementById('ev-calc-from');
    const toEl     = document.getElementById('ev-calc-to');
    const resultEl = document.getElementById('ev-calc-result');
    if (!fromEl || !toEl || !resultEl) return;
    let fromPct = parseInt(fromEl.value);
    let toPct   = parseInt(toEl.value);
    if (toPct <= fromPct) { toPct = Math.min(fromPct + 10, 100); toEl.value = toPct; }
    document.getElementById('ev-calc-from-val').textContent = fromPct;
    document.getElementById('ev-calc-to-val').textContent   = toPct;

    const kwhCharge  = car.batteryKwh * (toPct - fromPct) / 100;
    // En bil som inte kan snabbladda räknas på laddbox.
    state.laddFran = fromPct; state.laddTill = toPct;
    const snabb      = car.maxDcKw > 0;
    const dcStation  = snabb ? evSnabbladdare() : null;
    const effKw      = !snabb ? Math.min(11, car.maxAcKw || 11) : dcStation ? Math.min(car.maxDcKw, dcStation.maxEffKw) : car.maxDcKw;
    const tid        = snabb ? dcLaddtidMin(car.batteryKwh, fromPct, toPct, car.maxDcKw, dcStation ? dcStation.maxEffKw : null)
      : { min: Math.round(kwhCharge / effKw * 60), tillAttiMin: null, over80Min: 0 };
    const timeMin    = tid ? tid.min : 0;
    const minText    = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} tim ${m % 60} min`;
    const timeStr    = minText(timeMin);

    // Stationens eget pris i första hand. Saknas det (OCM:s fritext är oftast tom) räknar vi
    // på riksgenomsnittet ur operatörstabellen och säger det — "Pris saknas" var sant men
    // gav inget svar på frågan kalkylatorn finns till för.
    const rawPrice   = dcStation?.chargepricePerKwh || dcStation?.usageCost || '';
    const pris       = tolkaLaddpris(rawPrice);
    const snittKr    = snabb && state.laddpriser?.avgNationalKr || null;
    const krPerKwh   = pris.gratis ? 0 : (pris.krPerKwh || snittKr);
    const arSnitt    = !pris.gratis && !pris.krPerKwh && !!snittKr;
    const cost       = krPerKwh != null ? Math.round(kwhCharge * krPerKwh) : null;

    const realRange  = car.rangeKm ? Math.round(car.rangeKm * 0.85) : null;
    const rangeAdded = realRange   ? Math.round(realRange * (toPct - fromPct) / 100) : null;

    state.lastCalc = {
      carName: car.name, fromPct, toPct, kwhCharge: Math.round(kwhCharge * 10) / 10,
      effKw: Math.round(effKw), timeStr, cost: cost != null ? cost : null, prisSnitt: arSnitt, rangeAdded: rangeAdded || null,
      stationName: dcStation?.name || null,
      stationKm: dcStation ? dcStation.distanceKm : null,
      stationKw: dcStation ? Math.round(dcStation.maxEffKw) : null,
      krPerKwh: pris.gratis ? 0 : (krPerKwh != null ? krPerKwh : null),
      tidTill80: tid && tid.tillAttiMin != null ? minText(tid.tillAttiMin) : null,
      over80Min: tid ? tid.over80Min : 0
    };

    evElprisRemsa();
  };

  // ===== ELPRISREMSAN, valet Elpriset i ämneskartan =====
  //
  // Tre priser sida vid sida: spotpriset just nu i användarens elzon, vad samma kWh
  // ungefär kostar hemma (spot + skatt + rörlig nätavgift + moms) och närmaste publika
  // snabbladdare. Spotpriset hämtas från Bilresa (elprisetjustnu.se med timcache), samma
  // källa som faktakarusellens zonrad. Sover Bilresa visas remsan utan spotdelen tills
  // svaret kommer, i stället för att vänta på det.

  /** Zonen användaren valt för hand, annars den uppskattade ur positionen. */
  function aktuellElzon() {
    let vald = null;
    try { vald = localStorage.getItem('ev-elzon'); } catch (_) {}
    if (vald && /^SE[1-4]$/.test(vald)) return { zon: vald, hand: true };
    const auto = elzonFranPosition(state.lat, state.lon);
    return { zon: auto || 'SE3', hand: false, gissad: !auto };
  }

  function hamtaZonpris(zon) {
    if (state.elprisHamtar[zon]) return;
    state.elprisHamtar[zon] = true;
    fetch(BILRESA_API + '/api/electricity-price?zone=' + zon)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        // Bilresas schablon (_source "fallback") visas aldrig som ett riktigt pris.
        if (d && d._source === 'elprisetjustnu' && isFinite(d.spot)) state.elprisZon[zon] = d;
      })
      .catch(() => {})
      .finally(() => evElprisRemsa());
  }

  /** Elzonens snitt för vintern och sommaren de senaste 12 månaderna. Ett fel provas igen efter en minut. */
  function hamtaZonsnitt(zon) {
    if (state.elSnitt[zon] || state.elSnittHamtar[zon]) return;
    state.elSnittHamtar[zon] = true;
    const las = url => fetch(url + '?zone=' + zon)
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    // CarAdvice har snittet färdigt i databasen. Bilresa räknar det på plats och är reserv.
    las(CARADVICE + '/api/elpris/snitt')
      .catch(() => las(BILRESA_API + '/api/electricity-price/snitt'))
      .then(d => {
        if (!(d && d.vinter > 0 && d.sommar > 0 && d.snitt > 0)) throw new Error('inget snitt');
        state.elSnitt[zon] = d;
        evBytaRita();
      })
      .catch(() => { setTimeout(() => { state.elSnittHamtar[zon] = false; }, 60000); });
  }

  window.evValjElzon = function evValjElzon(zon) {
    try {
      if (zon === elzonFranPosition(state.lat, state.lon)) localStorage.removeItem('ev-elzon');
      else localStorage.setItem('ev-elzon', zon);
    } catch (_) {}
    evElprisRemsa();
  };

  /**
   * Elprisläget som ETT objekt, utan sidoeffekter: remsan ritar det och chatten får det som
   * kontext. Två egna uträkningar hade förr eller senare sagt olika saker om samma pris.
   * Alla kronor är inkl. moms utom `spot`, som är elbörsens pris exkl. moms.
   */
  function elprisLaget() {
    const { zon, hand, gissad } = aktuellElzon();
    const egen = state.elprisZon[zon];
    const ur = (state.elzoner || []).find(z => z.zone === zon);
    const spot = egen ? egen.spot : (ur ? ur.spot : null);
    const ek = state.elkostnad || {};
    const skattKr = isFinite(ek.skattKr) ? ek.skattKr : ENERGISKATT_KR;
    const elnatKr = isFinite(ek.elnatKr) ? ek.elnatKr : ELNAT_RORLIG_KR;
    const eget = egetElpris();
    const hemma = eget != null ? eget : hemmaprisKr(spot, skattKr, elnatKr);
    const calc = state.lastCalc || {};

    // Billigaste kommande kvarten, som ett hemmapris: det är DEN siffran som säger när det
    // lönar sig att schemalägga laddboxen.
    let billigast = null;
    if (egen && egen.cheapest && egen.cheapest.start) {
      const start = String(egen.cheapest.start);
      const idag = String(egen.updated || '').slice(0, 10);
      const tim = parseInt(start.slice(11, 13), 10);
      billigast = {
        nar: start.slice(0, 10) === idag ? 'i dag' : (tim < 7 ? 'i natt' : 'i morgon'),
        kl: start.slice(11, 16),
        kr: hemmaprisKr(egen.cheapest.spot, skattKr, elnatKr)
      };
    }

    // Närmaste snabbladdare: kalkylatorns station i första hand. Saknas den — stationskällan
    // (OpenChargeMap) svarar ibland tomt, och då står kartan kvar med förra sökningens
    // markörer medan remsan sa "Ingen snabbladdare hittad" (2026-12-13, Kungsbacka) — används
    // reserven ur /api/charging-price för positionen (hamtaNarmastLaddare).
    let st = calc.stationName
      ? { namn: calc.stationName, km: calc.stationKm, kw: calc.stationKw, kr: calc.krPerKwh, snitt: calc.prisSnitt }
      : null;
    // 2. Närmaste station med pris i sökresultatet, även AC: en bil utan snabbladdning, eller
    //    ett område där sökningen bara gav AC-laddare, har ändå en publik laddare med pris.
    if (!st) {
      const lista = ((state.lastData && state.lastData.stations) || []).slice()
        .sort((a, b2) => (a.distanceKm || 0) - (b2.distanceKm || 0));
      for (const s of lista) {
        const p = tolkaLaddpris(s.chargepricePerKwh || s.usageCost || '');
        if (p.gratis || p.krPerKwh) {
          st = { namn: s.name, km: s.distanceKm, kw: s.maxEffKw ? Math.round(s.maxEffKw) : null,
                 kr: p.gratis ? 0 : p.krPerKwh, snitt: false };
          break;
        }
      }
    }
    // 3. Reserven ur /api/charging-price. Ett FEL (429, 5xx, nätet) räknas inte som "ingen
    //    laddare": det provas igen efter en minut. Förut sparades felet som ett tomt svar och
    //    remsan sa "Ingen snabbladdare inom 15 km" resten av besöket (2026-12-13).
    const nyckel = state.lat != null ? state.lat.toFixed(3) + ',' + state.lon.toFixed(3) : null;
    const reserv = state.narmastLaddare;
    const fel = state.narmastFel;
    const reservFel = !!(fel && fel.nyckel === nyckel && Date.now() - fel.tid < 60000);
    const reservKlar = !nyckel || !!(reserv && reserv.nyckel === nyckel) || reservFel;
    if (!st && nyckel && reserv && reserv.nyckel === nyckel && reserv.namn) st = reserv;
    // 4. Senast kända laddare nära samma plats (sparad i webbläsaren, högst 7 dygn, inom 3 km):
    //    bättre än ett streck när alla källor svarar tomt för stunden.
    let senast = false;
    if (!st && nyckel && reservKlar) {
      const s = senastKandaLaddare();
      if (s) { st = s; senast = true; }
    }

    return { zon, hand, gissad, egen, spot, ek, skattKr, elnatKr, eget, hemma, calc, billigast, st, nyckel, reservKlar, reservFel, senast };
  }

  /**
   * Elprisläget som text till chatten, så den kan svara på "vad kostar elen nu?", "när är det
   * billigast att ladda?" och "är det billigare hemma?" med samma siffror som remsan visar.
   * Allt inkl. moms. Null när inget elpris hunnit hem — då ska chatten inte gissa ett.
   */
  function elprisKontext() {
    const L = elprisLaget();
    if (L.spot == null && L.eget == null) return null;
    const kr = (n) => n.toFixed(2).replace('.', ',');
    const rader = ['--- ELPRIS JUST NU (alla priser inkl. moms, kr/kWh) ---'];
    rader.push('Elzon: ' + L.zon + (L.hand ? ' (vald för hand)'
      : L.gissad ? ' (ingen position, standardzon)'
      : ' (uppskattad från positionen' + (state.city ? ', ' + state.city : '') + ')'));
    if (L.spot != null) {
      let s = 'Spotpris ' + L.zon + ' just nu: ' + kr(L.spot * 1.25) + ' (bara elen, före energiskatt och nätavgift)';
      const ovriga = (state.elzoner || []).filter(z => z.zone !== L.zon && isFinite(z.spot));
      if (ovriga.length) s += '. Övriga zoner: ' + ovriga.map(z => z.zone + ' ' + kr(z.spot * 1.25)).join(', ');
      rader.push(s);
    }
    if (L.eget != null) rader.push('Användarens eget elpris (ur elräkningen): ' + kr(L.eget));
    else if (L.hemma != null) rader.push('Elpris allt inräknat just nu (det man betalar per kWh hemma): ~' + kr(L.hemma)
      + ' (spot + energiskatt ' + Math.round(L.skattKr * 125) + ' öre + typisk rörlig nätavgift '
      + Math.round(L.elnatKr * 125) + ' öre, allt inkl. moms; fast nätavgift och elhandlarens påslag ingår inte)');
    if (L.billigast && L.billigast.kr != null)
      rader.push('Billigast kommande: ' + L.billigast.nar + ' kl ' + L.billigast.kl + ', hemmapris ~' + kr(L.billigast.kr));
    if (L.st && L.st.kr != null)
      rader.push('Närmaste publika snabbladdare: ' + L.st.namn
        + (L.st.km != null ? ', ' + L.st.km.toFixed(1).replace('.', ',') + ' km' : '')
        + (L.st.kw ? ', ' + L.st.kw + ' kW' : '') + ', ' + (L.st.kr === 0 ? 'gratis' : kr(L.st.kr))
        + (L.st.snitt ? ' (riksnitt, stationens eget pris saknas)' : ''));
    const lp = state.laddpriser;
    if (lp && isFinite(lp.avgNationalKr)) {
      let s = 'Publik snabbladdning i Sverige: riksnitt ' + kr(lp.avgNationalKr);
      if (lp.cheapest && isFinite(lp.cheapest.priceKr)) s += ', billigast ' + lp.cheapest.operator + ' ' + kr(lp.cheapest.priceKr);
      if (lp.priciest && isFinite(lp.priciest.priceKr)) s += ', dyrast ' + lp.priciest.operator + ' ' + kr(lp.priciest.priceKr);
      rader.push(s);
    }
    const c = L.calc;
    if (c.kwhCharge && L.hemma != null) {
      let s = 'Kalkylatorns laddning (' + String(c.kwhCharge).replace('.', ',') + ' kWh): hemma ~' + Math.round(c.kwhCharge * L.hemma) + ' kr';
      if (L.st && L.st.kr > 0) s += ', vid närmaste publika ~' + Math.round(c.kwhCharge * L.st.kr) + ' kr';
      rader.push(s);
    }
    return rader.join('\n');
  }

  function evElprisRemsa() {
    if (window.evLaddRita) window.evLaddRita();
    if (window.evMinRita) window.evMinRita();
    const el = document.getElementById('ev-elpris-remsa');
    if (!el) return;
    // Rita inte om medan någon skriver sitt eget pris: ett elpris som kommer in under tiden
    // hade tömt fältet. Fältets onchange ritar om när användaren är klar.
    if (document.activeElement && document.activeElement.id === 'ev-eget-elpris') return;
    const kr = (n) => n.toFixed(2).replace('.', ',');
    const L = elprisLaget();
    const { zon, hand, gissad, egen, spot, ek, skattKr, elnatKr, eget, hemma, calc, st } = L;
    const nod = document.getElementById('ev-nod-elpris');
    if (nod && hemma != null) nod.textContent = `${zon} ~${kr(hemma)} kr`;
    // Dold vy hämtar inget i onödan: zonens kvartspris och närmaste laddare behövs först när man
    // valt bil eller öppnat elpriset.
    if (!egen && (!el.hidden || state.carIndex != null)) hamtaZonpris(zon);
    if (!st && !L.reservKlar && (!el.hidden || state.carIndex != null)) hamtaNarmastLaddare(L.nyckel);
    if (st && !L.senast) sparaKandLaddare(st);

    const plats = hand ? 'vald för hand'
      : gissad ? 'ingen position, välj din zon'
      : (state.city ? esc(state.city) + ' · uppskattad från din position' : 'uppskattad från din position');

    // Ruta 1 visar elpriset ALLT INRÄKNAT (spot + energiskatt + rörlig nätavgift, inkl. moms):
    // det är priset man faktiskt betalar per kWh. Bara spotpriset (2,57) lästes som det riktiga
    // priset fast skatt och nät lägger på ungefär en krona (användaren 2026-12-13).
    const marknad = hemmaprisKr(spot, skattKr, elnatKr);
    const delar = spot != null
      ? `spot ${kr(spot * 1.25)} · skatt ${kr(skattKr * 1.25)} · nät ${kr(elnatKr * 1.25)}`
      : '';

    // Ruta 2 svarar på frågan "när ska jag ladda hemma?": billigaste kommande tiden, eller
    // användarens eget pris när det finns (då styr avtalet, inte börsen).
    const b = L.billigast;
    let hemmaEtikett, hemmaVarde, hemmaNot;
    if (eget != null) {
      hemmaEtikett = '🏠 Ladda hemma, ditt pris';
      hemmaVarde = `${kr(eget)} <small>kr/kWh</small>`;
      hemmaNot = 'Ur din elräkning' + (calc.kwhCharge ? ` · laddningen ~${Math.round(calc.kwhCharge * eget)} kr` : '');
    } else if (b && b.kr != null) {
      hemmaEtikett = `🏠 Ladda hemma ${b.nar === 'i natt' ? '🌙 ' : ''}${b.nar} kl ${b.kl}`;
      hemmaVarde = `~${kr(b.kr)} <small>kr/kWh</small>`;
      hemmaNot = 'Billigaste tiden, allt inräknat'
        + (calc.kwhCharge ? ` · laddningen ~${Math.round(calc.kwhCharge * b.kr)} kr` : '')
        + (marknad != null && b.kr < marknad ? `<br>Sparar ~${kr(marknad - b.kr)} kr/kWh mot nu` : '');
    } else {
      hemmaEtikett = '🏠 Ladda hemma, just nu';
      hemmaVarde = hemma != null ? `~${kr(hemma)} <small>kr/kWh</small>` : '…';
      hemmaNot = calc.kwhCharge && hemma != null ? `Laddningen ~${Math.round(calc.kwhCharge * hemma)} kr` : 'Allt inräknat';
    }

    // Eget pris ur elräkningen, t.ex. ett E.ON-avtal: det enda som stämmer på öret för just
    // den användaren. Sparas bara i webbläsaren.
    const egetFalt = `<div class="ev-elpris-eget">
        <label>Eget pris <input type="text" inputmode="decimal" id="ev-eget-elpris"
          value="${eget != null ? kr(eget) : ''}" placeholder="t.ex. 2,40"
          onchange="evSattEgetElpris(this.value)" aria-label="Eget elpris inklusive allt, i kronor per kWh"> kr/kWh</label>
        ${eget != null ? '<button type="button" onclick="evSattEgetElpris(\'\')">Återställ</button>' : ''}
      </div>`;

    let publik = `<div class="ev-elpris-varde">–</div><div class="ev-elpris-not">${
      !L.reservKlar ? 'Söker närmaste laddare…'
      : L.reservFel ? 'Kunde inte hämta laddare just nu, provar igen om en minut'
      : state.lastData && state.lastData.sourceError ? 'Laddstationsdatan svarar inte just nu, försök igen om en stund'
      : 'Ingen publik laddare med pris inom 15 km'}</div>`;
    if (st) {
      const namn = st.namn.length > 28 ? st.namn.slice(0, 26) + '…' : st.namn;
      const avst = st.km != null ? ' · ' + st.km.toFixed(1).replace('.', ',') + ' km' : '';
      const varde = st.kr === 0 ? 'Gratis'
        : st.kr != null ? `${kr(st.kr)} <small>kr/kWh</small>` : 'Pris saknas';
      publik = `<div class="ev-elpris-varde">${varde}</div>
        <div class="ev-elpris-not">${esc(namn)}${avst}${st.kw ? ' · ' + st.kw + ' kW' : ''}${st.snitt ? ' · riksnitt, stationens pris saknas' : ''}${L.senast ? ' · senast kända' : ''}</div>`;
    }

    const knappar = ['SE1', 'SE2', 'SE3', 'SE4'].map(z =>
      `<button type="button" class="ev-elpris-zon${z === zon ? ' aktiv' : ''}" onclick="evValjElzon('${z}')" aria-pressed="${z === zon}">${z}</button>`).join('');

    // Billigaste zonen just nu, ur samma timme: säger varför priset skiljer mot en vän i Luleå.
    let zonJmf = '';
    if (spot != null && state.elzoner && state.elzoner.length >= 2) {
      const lagst = state.elzoner.slice().sort((x, y) => x.spot - y.spot)[0];
      zonJmf = lagst.zone === zon
        ? '<br>🏆 Lägst i landet just nu'
        : `<br>Lägst just nu: <strong>${lagst.zone}</strong> ~${kr(hemmaprisKr(lagst.spot, skattKr, elnatKr))} kr`;
    }

    const bil = evBil(), kort = bil ? evElprisKort(bil, L, state.elzoner, (state.laddpriser || {}).avgNationalKr) : [];
    const jmf = kort.length ? '<div class="ev-lad-mellan">Så mycket kostar elen till ' + esc(bil.name) + '</div><div class="ev-lad-tips">' + evTipsrutor(kort) + '</div>' : '';

    evFyll(el, `
      <div class="ev-elpris-topp">
        <div class="ev-elpris-huvud">
          <div class="ev-elpris-ikon" aria-hidden="true">⚡</div>
          <div>
            <div class="ev-elpris-rubrik">Elpriset just nu</div>
            <div class="ev-elpris-plats"><b>${zon}</b> · ${plats}</div>
          </div>
        </div>
        <div class="ev-elpris-zoner" role="group" aria-label="Välj elzon">${knappar}</div>
      </div>
      <div class="ev-elpris-rutor">
        <div class="ev-elpris-ruta ev-k3" style="--ton:#fbbf24">
          <div class="ev-elpris-etikett">⚡ Elpris ${zon}, allt inräknat</div>
          <div class="ev-elpris-varde">${marknad != null ? `~${kr(marknad)} <small>kr/kWh</small>` : '…'}</div>
          <div class="ev-elpris-not">${spot != null ? delar : 'Hämtar elpriset…'}${zonJmf}</div>
        </div>
        <div class="ev-elpris-ruta ev-k3" style="--ton:#86efac">
          <div class="ev-elpris-etikett">${hemmaEtikett}</div>
          <div class="ev-elpris-varde">${hemmaVarde}</div>
          <div class="ev-elpris-not">${hemmaNot}</div>
          ${egetFalt}
        </div>
        <div class="ev-elpris-ruta ev-k3" style="--ton:#93c5fd">
          <div class="ev-elpris-etikett">🔌 Publik laddning, närmast</div>
          ${publik}
        </div>
      </div>
      ${jmf}
      <div class="ev-elpris-kalla"><strong>Alla priser inkl. moms.</strong> Spotpris från <a href="https://www.elprisetjustnu.se" target="_blank" rel="noopener">elprisetjustnu.se</a>.
        Priset allt inräknat är spot plus energiskatt ${Math.round(skattKr * 125)} öre och typisk rörlig nätavgift ${Math.round(elnatKr * 125)} öre per kWh${ek.kontrollerad ? ' (kontrollerat ' + esc(ek.kontrollerad) + ')' : ''}; fast nätavgift och elhandlarens påslag ingår inte, och ditt elnätsbolag avgör exakt pris.</div>`);
  }

  /**
   * Reserv för remsans publika ruta: närmaste snabbladdare för positionen ur
   * /api/charging-price. En gång per position; ett tomt svar sparas också, så remsan inte
   * frågar om och om igen.
   */
  function hamtaNarmastLaddare(nyckel) {
    if (state.narmastHamtar === nyckel) return;
    state.narmastHamtar = nyckel;
    fetch(`${API}/api/charging-price?lat=${state.lat}&lon=${state.lon}`)
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(d => {
        state.narmastFel = null;
        state.narmastLaddare = d && d.source === 'nearest-station' && d.station && d.priceKr > 0
          ? { nyckel, namn: d.station, km: d.distanceKm, kw: d.maxKw ? Math.round(d.maxKw) : null, kr: d.priceKr, snitt: false }
          : { nyckel };
      })
      .catch(() => {
        state.narmastFel = { nyckel, tid: Date.now() };
        // Ritar om efter en minut, då provas reserven igen.
        setTimeout(() => evElprisRemsa(), 61000);
      })
      .finally(() => { state.narmastHamtar = null; if (document.getElementById('ev-calc-card')) window.evCalcUpdate(); else evElprisRemsa(); });
  }

  /** Vanliga publika laddare för laddsidan, när ingen stationssökning gjorts. En gång per position; ett fel provas igen efter en minut. */
  function hamtaPublikaLaddare(nyckel) {
    const p = state.publikaLaddare;
    if (state.publikaHamtar === nyckel || (p && p.nyckel === nyckel) || Date.now() - (state.publikaFel || 0) < 60000) return;
    state.publikaHamtar = nyckel;
    fetch(`${API}/api/public-chargers?lat=${state.lat}&lon=${state.lon}`)
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(d => { state.publikaLaddare = { nyckel, laddare: Array.isArray(d) ? d : [] }; })
      .catch(() => { state.publikaFel = Date.now(); setTimeout(() => window.evLaddRita(), 61000); })
      .finally(() => { state.publikaHamtar = null; window.evLaddRita(); });
  }

  const KAND_LADDARE = 'ev-kand-laddare';
  /** Sparar den laddare remsan visar, med position och tid, för reserv steg 4. */
  function sparaKandLaddare(st) {
    if (state.lat == null || !st || !st.namn) return;
    try {
      localStorage.setItem(KAND_LADDARE, JSON.stringify({ lat: state.lat, lon: state.lon, tid: Date.now(),
        namn: st.namn, km: st.km, kw: st.kw, kr: st.kr, snitt: !!st.snitt }));
    } catch (_) {}
  }
  /** Senast kända laddare om den sparades inom 3 km och 7 dygn, annars null. */
  function senastKandaLaddare() {
    try {
      const s = JSON.parse(localStorage.getItem(KAND_LADDARE) || 'null');
      if (!s || !s.namn || state.lat == null || Date.now() - s.tid > 7 * 864e5) return null;
      const dy = (s.lat - state.lat) * 111, dx = (s.lon - state.lon) * 111 * Math.cos(state.lat * Math.PI / 180);
      return Math.hypot(dx, dy) <= 3 ? { namn: s.namn, km: s.km, kw: s.kw, kr: s.kr, snitt: s.snitt } : null;
    } catch (_) { return null; }
  }

  /** Användarens eget elpris i kr/kWh, eller null. Rimlighetsspärr 0,10–10 kr. */
  function egetElpris() {
    let v = null;
    try { v = localStorage.getItem('ev-eget-elpris'); } catch (_) {}
    const n = v != null ? parseFloat(String(v).replace(',', '.')) : NaN;
    return isFinite(n) && n >= 0.1 && n <= 10 ? n : null;
  }

  window.evSattEgetElpris = function evSattEgetElpris(varde) {
    const n = parseFloat(String(varde || '').replace(',', '.'));
    try {
      if (isFinite(n) && n >= 0.1 && n <= 10) localStorage.setItem('ev-eget-elpris', String(n));
      else localStorage.removeItem('ev-eget-elpris');
    } catch (_) {}
    document.getElementById('ev-elpris-remsa').evHtml = null;   // ett ogiltigt pris ska också bort ur fältet
    evElprisRemsa();
  };

  // ===== RUTTPLANERING =====
  /**
   * Ruttplaneraren, valet "Planera rutt" i ämneskartan (2026-12-20; förut en egen knapp under
   * kontrollerna). Ett enda element under hela besöket, se setOutput.
   */
  function evRuttpanel() {
    if (state.ruttpanel) return state.ruttpanel;
    const panel = state.ruttpanel = document.createElement('div');
    panel.id = 'ev-route-panel';
    panel.className = 'ev-route-panel';
    panel.innerHTML = '<div class="ev-lad-huvud"><strong>Planera rutt med laddstopp</strong><span id="ev-route-bil"></span></div>'
      + '<div class="ev-route-vag"><i class="ev-route-dot start">A</i><span id="ev-route-start-label">Din position (GPS)</span>'
      + '<i class="ev-route-dot end">B</i><input class="ev-route-input" id="ev-route-end" type="text" placeholder="T.ex. Göteborg, Oslo eller Legoland" aria-label="Destination i Sverige, Norge eller Danmark">'
      + '<button type="button" class="ev-route-btn" id="ev-route-go">Sök</button></div>'
      + '<label class="ev-resa-retur"><input type="checkbox" id="ev-route-retur" checked>Tur och retur</label><div id="ev-route-result" aria-live="polite"></div><div id="ev-route-karta"></div>'
      + '<div class="ev-nara"><div class="ev-lad-fraga">Laddstationer nära dig</div><div id="ev-nara-val"></div><div id="ev-nara-ut"></div></div>';
    panel.querySelector('#ev-route-go').addEventListener('click', planRoute);
    panel.querySelector('#ev-route-retur').addEventListener('change', function () { if (state.ruttKarta) planRoute(); });
    panel.querySelector('#ev-route-end').addEventListener('keydown', function (e) { if (e.key === 'Enter') planRoute(); });
    return panel;
  }

  /** Kartan i ruttplaneraren: rutten när man planerat en, annars laddstationerna nära dig. */
  function evVisaKarta() {
    const el = document.getElementById('ev-map');
    if (!el || state.hubbAmne !== 'Planera rutt') return;   // dold karta får fel mått
    setTimeout(function () {
      if (!el.parentElement.offsetWidth) return;
      if (state.ruttKarta) renderRouteMap.apply(null, state.ruttKarta);
      else if (state.lastData) renderMap(state.lat, state.lon, state.kartStationer || []);
      else el.style.display = 'none';
    }, 60);
  }

  /** Körs när man väljer i ämneskartan, och när sidan ritats om. */
  /** Kanalerna i "Min elbil". Resten av menyn är allmän. */
  function evArMin(kanal) { return ['Min elbil', 'Min laddning', 'Min räckvidd', 'Elpriset', 'Planera rutt', 'Resekostnad'].indexOf(kanal) >= 0; }

  function evVerktygByts(kanal) {
    if (kanal === 'Elpriset') evElprisRemsa();
    if (kanal !== 'Planera rutt') return;
    sokStationer();
    const bil = evBil();
    document.getElementById('ev-route-bil').textContent = bil ? 'Laddstoppen räknas för ' + bil.name : 'Välj en elbil överst på sidan, så räknas laddstoppen för den';
    document.getElementById('ev-route-start-label').textContent = state.city || 'Din position (GPS)';
    evVisaKarta();
  }

  /** Rutten räknades för en annan bil: ta bort den hellre än att visa fel laddstopp. */
  function evGlomRutt() {
    if (!state.ruttKarta) return;
    state.ruttKarta = state.lastRoute = null;
    state.ruttpanel.querySelector('#ev-route-result').textContent = 'Du har bytt bil. Sök igen, så räknas laddstoppen om.';
  }

  /** En ort eller sevärdhet i Sverige, Norge eller Danmark (bara Sverige till 2026-12-30, så Oslo gav en gata). */
  async function geocodeCity(city) {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(city)}&format=json&limit=1&addressdetails=1&accept-language=sv&countrycodes=se,no,dk`,
      { headers: { 'User-Agent': 'EV-Laddning-App/1.0' } }
    );
    const d = await r.json();
    if (!d.length) throw new Error(`Kunde inte hitta "${city}" i Sverige, Norge eller Danmark`);
    return { lat: parseFloat(d[0].lat), lon: parseFloat(d[0].lon), display: evPlatsnamn(d[0]) };
  }

  /** "Göteborg", "Oslo, Norge" eller "Legoland, Billund, Danmark": landet syns så fort det inte är Sverige. */
  function evPlatsnamn(traff) {
    const namn = traff.display_name.split(',')[0].trim(), a = traff.address || {};
    if (!a.country || a.country_code === 'se') return namn;
    const ort = a.city || a.town || a.village || '';
    return [namn].concat(ort && ort !== namn ? [ort] : [], a.country).join(', ');
  }

  async function getOsrmRoute(startLat, startLon, endLat, endLon) {
    const url = `https://router.project-osrm.org/route/v1/driving/${startLon},${startLat};${endLon},${endLat}?geometries=geojson&overview=full`;
    const r = await fetch(url, { headers: { 'User-Agent': 'EV-Laddning-App/1.0' } });
    if (!r.ok) return null;
    const d = await r.json();
    if (!d.routes?.length) return null;
    return {
      coordinates: d.routes[0].geometry.coordinates,   // [[lon,lat], ...]
      distanceKm:  Math.round(d.routes[0].distance / 100) / 10,
      durationMin: Math.round(d.routes[0].duration / 60)
    };
  }

  async function planRoute() {
    const endCity  = document.getElementById('ev-route-end')?.value?.trim();
    const resultEl = document.getElementById('ev-route-result');
    if (!resultEl) return;
    if (!endCity) {
      resultEl.innerHTML = '<p style="color:#ef4444;font-size:.82rem;margin:8px 0">Ange din destination.</p>';
      return;
    }
    if (!state.lat || !state.lon) {
      resultEl.innerHTML = '<p style="color:#ef4444;font-size:.82rem;margin:8px 0">GPS-position saknas — tillåt platsåtkomst och försök igen.</p>';
      return;
    }
    if (state.carIndex === null) {
      resultEl.innerHTML = '<p style="color:#ef4444;font-size:.82rem;margin:8px 0">Välj en elbil överst på sidan först.</p>';
      return;
    }
    const btn = document.getElementById('ev-route-go');
    btn.disabled = true; btn.textContent = 'Söker…';
    state.lastRoute = null;
    resultEl.innerHTML = '<div style="color:rgba(147,197,253,.55);font-size:.82rem;margin-top:8px">Hämtar rutt och laddstationer…</div>';
    try {
      const eg = await geocodeCity(endCity);
      const sg  = { lat: state.lat, lon: state.lon, display: state.city || 'Din position' };
      const stopsUrl = `${API}/api/route-stations?startLat=${sg.lat}&startLon=${sg.lon}&endLat=${eg.lat}&endLon=${eg.lon}&carIndex=${state.carIndex}${document.getElementById('ev-route-retur').checked ? '&returnTrip=true' : ''}`;

      // Fetch OSRM route + charging stops in parallel
      const [osrm, resp] = await Promise.all([
        getOsrmRoute(sg.lat, sg.lon, eg.lat, eg.lon).catch(() => null),
        fetch(stopsUrl)
      ]);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      renderRouteResult(data, sg, eg, osrm);
      if (state.lastRoute) triggerRouteProactiveMessage();
      state.ruttKarta = [sg, evAllaStopp(data), eg, osrm?.coordinates];
      evVisaKarta();
    } catch (e) {
      resultEl.innerHTML = `<p style="color:#ef4444;font-size:.82rem;margin:8px 0">Fel: ${esc(e.message)}</p>`;
    } finally {
      btn.disabled = false; btn.textContent = 'Sök';
    }
  }

  function renderRouteMap(sg, stops, eg, osrmCoords) {
    if (!window.L) return;
    const mapEl = document.getElementById('ev-map');
    if (!mapEl) return;
    mapEl.style.display = 'block';

    // Clear previous route polyline and markers
    if (evRoutePolyline) { evRoutePolyline.remove(); evRoutePolyline = null; }
    evMapMarkers.forEach(m => m.remove()); evMapMarkers = [];

    const markerPoints = [
      [sg.lat, sg.lon],
      ...stops.map(s => [s.station.lat, s.station.lon]),
      [eg.lat, eg.lon]
    ];

    // Use real road geometry from OSRM if available, otherwise straight line
    const polylinePoints = osrmCoords
      ? osrmCoords.map(([lon, lat]) => [lat, lon])
      : markerPoints;

    if (!evMap) {
      evMap = L.map('ev-map', { zoomControl: true }).setView(markerPoints[0], 7);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>', maxZoom: 19
      }).addTo(evMap);
    }
    evMap.invalidateSize();
    evMap.fitBounds(L.latLngBounds(polylinePoints).pad(0.07));

    // Road route line — solid if real OSRM geometry, dashed if straight-line fallback
    evRoutePolyline = L.polyline(polylinePoints, {
      color: '#3b82f6', weight: 4, opacity: 0.75,
      dashArray: osrmCoords ? null : '8 6'
    }).addTo(evMap);

    const makeIcon = (color, label) => L.divIcon({
      className: '',
      html: `<div style="width:30px;height:30px;border-radius:50%;background:${color};border:2.5px solid #fff;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;color:#111;box-shadow:0 2px 8px rgba(0,0,0,0.45)">${label}</div>`,
      iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -15]
    });

    evMapMarkers.push(L.marker([sg.lat, sg.lon], { icon: makeIcon('#22c55e', 'A') }).addTo(evMap).bindPopup(`<b>Start</b><br>${esc(sg.display)}`));
    stops.forEach(stop => {
      const s = stop.station;
      const kw = Math.round(s.maxEffKw);
      evMapMarkers.push(L.marker([s.lat, s.lon], { icon: makeIcon('#f59e0b', stops.filter(o => o.station.lat === s.lat && o.station.lon === s.lon).map(o => o.order).join('+')) })
        .addTo(evMap)
        .bindPopup(`<b>${esc(s.name)}</b><br>⚡ ${kw} kW · ${s.connectorType}<br>📍 ${stop.hem ? "Hemvägen, " : ""}${stop.distanceFromStartKm} km från ${stop.hem ? esc(eg.display) : "start"}`));
    });
    evMapMarkers.push(L.marker([eg.lat, eg.lon], { icon: makeIcon('#ef4444', 'B'), zIndexOffset: 1000 }).addTo(evMap).bindPopup(`<b>Destination</b><br>${esc(eg.display)}`));

    setTimeout(() => evMap && evMap.invalidateSize(), 100);
  }

  /** Stoppen dit och hem i en följd. Hemvägens stopp får numren efter dem på vägen dit. */
  function evAllaStopp(data) {
    const hem = data.returnTrip ? data.returnTrip.stops : [];
    return data.stops.concat(hem.map(function (s) { return Object.assign({}, s, { order: data.stopsNeeded + s.order, hem: true }); }));
  }

  /** Priset på en laddare. Servern har redan räknat om norska och danska kronor till svenska. */
  function evStoppPris(s) { return s.chargepricePerKwh || s.usageCost || (evUtomlands(s) ? 'priset står i operatörens app' : ''); }

  /** Svaret först: behöver man ladda på vägen dit, och på vägen hem? */
  function evRuttSvar(data, till) {
    const ggr = function (n) { return n === 1 ? 'en gång' : n + ' gånger'; };
    const ruta = function (ladda, rubrik, text) { return '<div class="' + (ladda ? 'ladda' : 'klar') + '"><strong>' + (ladda ? '⚡ ' : '✅ ') + rubrik + '</strong>' + text + '</div>'; };
    const h = data.returnTrip, kvar = data.arrivalPct;
    let ut = ruta(data.stopsNeeded, data.stopsNeeded ? 'Dit: ladda ' + ggr(data.stopsNeeded) : 'Dit: du behöver inte ladda',
      kvar == null ? '' : 'Du kommer fram med ungefär ' + kvar + ' % kvar.');
    if (h) {
      let text = 'Du är hemma med ungefär ' + h.arrivalPct + ' % kvar.';
      if (h.stopsNeeded) {
        const forsta = h.stops.length && h.stops[0].order === 1 ? h.stops[0].distanceFromStartKm : null;
        text = (forsta == null ? '' : forsta < 10 ? 'Ladda redan vid ' + till + ', innan du kör hem. ' : 'Första laddstoppet ligger ' + Math.round(forsta) + ' km från ' + till + '. ')
          + (h.fullChargeEnough ? 'Kan du ladda fullt medan du är där behöver du inte stanna på vägen.' : 'Även med fullt batteri därifrån behöver du ladda på vägen.');
      }
      ut += ruta(h.stopsNeeded, h.stopsNeeded ? 'Hem: ladda ' + ggr(h.stopsNeeded) : 'Hem: du behöver inte ladda', text);
    }
    return '<div class="ev-rutt-svar">' + ut + '</div>';
  }

  function renderRouteResult(data, sg, eg, osrm) {
    const resultEl = document.getElementById('ev-route-result');
    const { totalDistanceKm, stopsNeeded, carName, stops } = data, hem = data.returnTrip || null;
    const displayKm   = Math.round(osrm?.distanceKm ?? totalDistanceKm);
    const driveStr    = osrm?.durationMin
      ? ` · cirka ${osrm.durationMin >= 60 ? Math.floor(osrm.durationMin / 60) + ' tim ' : ''}${osrm.durationMin % 60} min`
      : '';
    const till = esc(eg.display), fran = esc(sg.display);
    state.lastRoute = { destination: eg.display, startDisplay: sg.display, distanceKm: displayKm, durationMin: osrm?.durationMin ?? null, carName, stops, stopsNeeded, arrivalPct: data.arrivalPct, returnTrip: hem };

    const rad = (cls, label, namn, meta) => `<div class="ev-route-stop"><div class="ev-route-dot ${cls}" style="flex-shrink:0">${label}</div><div class="ev-route-info"><div class="ev-route-name">${namn}</div>${meta.filter(Boolean).map(m => `<div class="ev-route-meta">${m}</div>`).join('')}</div></div>`;
    const line = '<div style="display:flex;margin-left:13px;margin-bottom:3px;"><div class="ev-route-line" style="height:18px"></div></div>';
    const kvar = pct => pct == null ? '' : ` · cirka ${pct} % kvar`;
    const allaStopp = evAllaStopp(data);
    const stoppRader = hemvag => allaStopp.filter(s => !!s.hem === hemvag).map(stop => {
      const s = stop.station, price = evStoppPris(s);
      return line + rad('', stop.order, esc(s.name), [
        `⚡ ${Math.round(s.maxEffKw)} kW · ${esc(s.connectorType)}${price ? ' · ' + esc(price) : ''}${s.address ? ' · ' + esc(s.address) : ''}`,
        `📍 ${stop.distanceFromStartKm < 1 ? 'Mindre än 1' : Math.round(stop.distanceFromStartKm)} km från ${hemvag ? till : 'start'}${s.distanceKm > 15 ? ` · ${Math.round(s.distanceKm)} km från rutten` : ''}`]);
    }).join('');
    // Backenden vidgar sökradien till 80 km, men hittas ändå inget ska det SÄGAS: förut
    // stod "2 laddningar rekommenderat" över ett enda kort, och luckan syntes inte.
    const lucka = (saknade, vag) => saknade <= 0 ? '' : line + `<div style="color:rgba(245,158,11,.85);font-size:.78rem;padding:8px 12px;background:rgba(245,158,11,.06);border:1px solid rgba(245,158,11,.2);border-radius:10px;margin:2px 0 4px;">
        ⚠️ ${saknade === 1 ? 'Ett laddstopp' : saknade + ' laddstopp'} på vägen ${vag} saknar kompatibel station inom 80 km från rutten. Planera ${saknade === 1 ? 'det' : 'dem'} manuellt via Open Charge Map.
      </div>`;

    let html = `<div style="font-size:12.5px;color:rgba(147,197,253,.8);margin:10px 0 0;">${fran} till ${till}: ${displayKm} km${driveStr}${hem ? ' åt varje håll' : ''} · ${esc(carName)}</div>` + evRuttSvar(data, till);
    if (allaStopp.length || stopsNeeded || hem?.stopsNeeded) {
      html += '<div class="ev-route-timeline">' + rad('start', 'A', fran, ['Start · fullt batteri'])
        + stoppRader(false) + lucka(stopsNeeded - stops.length, 'dit')
        + line + rad('end', 'B', till, [`Framme · ${displayKm} km${kvar(data.arrivalPct)}`]);
      if (hem) html += stoppRader(true) + lucka(hem.stopsNeeded - hem.stops.length, 'hem')
        + line + rad('start', 'A', fran, [`Hemma · ${Math.round(hem.totalDistanceKm)} km från ${till}${kvar(hem.arrivalPct)}`]);
      html += '</div>';
    }
    html += '<p class="ev-rutt-not">Räknat med fullt batteri när du kör och efter varje laddstopp, och på räckvidden i verkligheten (85 % av WLTP). På vintern går det åt mer.'
      + (allaStopp.some(s => s.station.country === 'NO' || s.station.country === 'DK') ? ' Priser i Norge och Danmark är omräknade till svenska kronor.' : '') + '</p>';
    resultEl.innerHTML = html + '<a class="ev-byta-ga" href="' + esc(evResaLank({ start: sg.display, dest: eg.display, km: displayKm, retur: !!hem })) + '"><span aria-hidden="true">⚖️</span>Vad kostar resan mot bensin?<em aria-hidden="true">→</em></a>';
  }

  /**
   * Hur mycket av batteriet som går åt till första laddstoppet, eller till målet utan stopp.
   * Räknas här, för språkmodellen räknade fel på egen hand. Verklig räckvidd = 85 % av WLTP.
   */
  function evRuttBehov(r, cars) {
    const bil = cars.find(function (c) { return c.name === r.carName; });
    if (!bil || !bil.rangeKm) return null;
    const km = Math.round(r.stops.length ? r.stops[0].distanceFromStartKm : r.distanceKm);
    const atgang = Math.round(km / (bil.rangeKm * 0.85) * 100);
    return { km: km, atgang: atgang, start: Math.min(100, Math.ceil((atgang + 10) / 5) * 5) };
  }

  /** Hemvägen i samma fråga, med svaret uträknat: språkmodellen ska inte räkna själv. */
  function evHemFraga(h) {
    if (!h) return "";
    return h.stopsNeeded === 0
      ? " Jag kör tur och retur, och hemvägen klaras på samma laddning. Säg det kort."
      : " Jag kör tur och retur och behöver ladda " + h.stopsNeeded + (h.stopsNeeded === 1 ? " gång" : " gånger") + " på hemvägen"
        + (h.fullChargeEnough ? ", men inte om jag laddar fullt på plats" : "") + ". Säg kort hur jag bör lägga upp hemresan.";
  }

  /** Frågan som ställs åt användaren när rutten är klar. Bilen står alltid med. */
  function evRuttFraga(r, behov) {
    const till = r.stopsNeeded === 0 ? "hela vägen" : "till första laddstoppet (" + (behov ? behov.km : "?") + " km)";
    const batteri = behov ? " Det går åt ungefär " + behov.atgang + " % av batteriet " + till + ", så jag bör ha minst " + behov.start + " % när jag kör." : "";
    return "Jag har precis planerat en rutt till " + r.destination + " (" + r.distanceKm + " km) med min " + r.carName
      + (r.stopsNeeded === 0
        ? ", och den klarar sträckan utan laddningsstopp." + batteri + " Ge mig ett par konkreta tips inför resan."
        : " och " + r.stopsNeeded + " laddningsstopp." + batteri + " Sammanfatta rutten och laddstoppet kort, och säg hur mycket jag bör ladda innan jag kör.") + evHemFraga(r.returnTrip);
  }

  async function triggerRouteProactiveMessage() {
    const context = buildStationContext();
    const r = state.lastRoute;
    if (!r) return;
    // Utan de gamla chattraderna: hade man frågat om en annan bil förut räknade boten rutten på den.
    const messages = [{ role: "user", content: evRuttFraga(r, evRuttBehov(r, state.cars)) }];

    const fabLabel = document.querySelector(".ev-chat-fab-label");
    if (fabLabel) fabLabel.textContent = "💬 Ny info om din rutt!";

    if (!chatIsOpen()) chatSetOpen(true);
    const quickEl = document.getElementById("ev-chat-quick");
    if (quickEl) quickEl.classList.add("ev-chat-quick-off");

    // Ruttipset ÄR en fråga till chatboten — samma Groq-anrop som en tippad fråga, bara
    // formulerad åt användaren. Fram till 2026-08-22 gick den här vägen förbi BÅDE spärren
    // och räknaren, så en rutt till Stockholm gav ett AI-svar utan att potten rördes: baren
    // stod stilla och det såg ut som att räkningen var trasig. Den var inte trasig — den
    // såg aldrig det här anropet.
    if (!evHasUnlimited()) {
      if (evDemoRemaining() <= 0) {
        var gate = chatAppendBot("Du har använt dina " + EV_DEMO_MAX + " gratis frågor den här timmen, så jag hoppar över ruttipset. Vänta en stund, eller prenumerera för obegränsat.", false);
        var lb = document.createElement("button");
        lb.className = "ev-chat-retry"; lb.textContent = "💳 Prenumerera";
        lb.onclick = evOpenSubscribePopup; gate.appendChild(lb);
        evUpdateChatDemoUI();
        return;
      }
      evConsumeDemo();
    }

    let resp;
    try {
      resp = await fetch(`${API}/api/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages, context })
      });
    } catch (_) {
      if (fabLabel) fabLabel.textContent = "✨ Fråga AI";
      return;
    }
    if (!resp.ok || !resp.body) {
      if (fabLabel) fabLabel.textContent = "✨ Fråga AI";
      return;
    }

    const msgsEl = document.getElementById("ev-chat-messages");
    const outer  = document.createElement("div");
    const bubble = document.createElement("div");
    bubble.className = "ev-chat-bubble bot";
    outer.appendChild(bubble);
    msgsEl.appendChild(outer);
    msgsEl.scrollTop = msgsEl.scrollHeight;

    const reader  = resp.body.getReader();
    const decoder = new TextDecoder();
    let fullText  = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        decoder.decode(value, { stream: true }).split("\n").forEach(line => {
          if (!line.startsWith("data: ")) return;
          const d = line.slice(6).trim();
          if (d === "[DONE]") return;
          try { fullText += String(JSON.parse(d)).replace(/^\[ERR\]/, ''); bubble.innerHTML = chatMarkdown(fullText); msgsEl.scrollTop = msgsEl.scrollHeight; } catch(e) {}
        });
      }
    } catch(_) {}

    if (fullText) { chatHistory.push({ role: "assistant", content: fullText }); saveChatHistory(); }
    if (fabLabel) setTimeout(() => { fabLabel.textContent = "✨ Fråga AI"; }, 10000);
  }

  initChat();
})();
