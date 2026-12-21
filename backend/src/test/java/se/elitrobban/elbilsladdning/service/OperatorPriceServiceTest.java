package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Tester för operatörsprislistan. Ren logik utan beroenden —
 * matchning på operatörsnamn med stationsnamn som reserv.
 *
 * @author Robert Andersson Kopler
 */
class OperatorPriceServiceTest {

    private final OperatorPriceService service = new OperatorPriceService();
    private static final String TESLA_DAG = "~6,10 kr/kWh kl 09–20 · kl 00–09 3,30 · kl 20–24 4,80 · Tesla Member 4,50 (+125 kr/mån)";

    {   // 13:00 i Stockholm: dagpriset
        service.sattKlocka(java.time.Clock.fixed(java.time.Instant.parse("2026-12-21T12:00:00Z"), java.time.ZoneId.of("Europe/Stockholm")));
    }

    @Test
    void matcharOperatorSkiftlagesokansligt() {
        assertThat(service.getApproxPrice("IONITY GmbH", null)).isEqualTo("~6,96 kr/kWh");
    }

    @Test
    void fallerTillbakaPaStationsnamn() {
        assertThat(service.getApproxPrice("Okänd operatör AB", "Tesla Supercharger Halmstad"))
                .isEqualTo(TESLA_DAG);
    }

    @Test
    void okandOperatorOchStationGerNull() {
        assertThat(service.getApproxPrice("Lokal BRF", "Garage Norr")).isNull();
    }

    @Test
    void nullVardenGerNull() {
        assertThat(service.getApproxPrice(null, null)).isNull();
    }

    @Test
    void ocmPlaceholderIgnoreras() {
        // "(Unknown Operator)" är OCM:s platshållare och får inte prismatchas,
        // men stationsnamnet ska fortfarande provas
        assertThat(service.getApproxPrice("(Unknown Operator)", "Lidl Kungsbacka"))
                .isEqualTo("~5,80 kr/kWh");
    }

    @Test
    void merSpecifikOperatorVinnerOverGenerell() {
        // "kungsbacka volvo" ligger före mindre specifika nycklar i listan
        assertThat(service.getApproxPrice("Kungsbacka Volvo Bil AB", null))
                .isEqualTo("~6,35 kr/kWh");
    }

    @Test
    void easyparkMatcharBetalplattformen() {
        assertThat(service.getApproxPrice("Easypark", null)).isEqualTo("~6,90 kr/kWh");
    }

    @Test
    void ikeaVisarGratisForKunder() {
        assertThat(service.getApproxPrice("IKEA Kållered", null)).isEqualTo("Gratis (för kunder)");
    }

    @Test
    void virtaFarEnUppgiftMenAldrigEttTal() {
        // Atteviks Jönköping - Virta (2026-10-11) visade inget pris alls. Ägaren sätter priset,
        // så kortet säger det — och raden får inte smyga in i snittet eller ytterligheterna.
        String virta = service.getApproxPrice("VIRTA", "Atteviks Jönköping - Virta");
        assertThat(virta).contains("Virta-appen");
        assertThat(service.parseKr(virta)).isNull();
    }

    // --- parseKr ---

    @Test
    void parseKrLaserSvensktDecimalkomma() {
        assertThat(service.parseKr("~6,96 kr/kWh")).isEqualTo(6.96);
    }

    @Test
    void parseKrGerNullForGratisOchNull() {
        assertThat(service.parseKr("Gratis (för kunder)")).isNull();
        assertThat(service.parseKr(null)).isNull();
        assertThat(service.parseKr("")).isNull();
    }

    // --- nationalAverageKr ---

    @Test
    void riksgenomsnittLiggerIRimligtSpann() {
        double avg = service.nationalAverageKr();
        // Tabellvärdena spänner ~3,29–6,96 kr/kWh — snittet måste ligga däremellan
        assertThat(avg).isBetween(2.99, 6.96);
    }

    // --- billigast / dyrast ---

    @Test
    void ytterligheternaHittarBilligastOchDyrast() {
        var billig = service.billigast();
        var dyr    = service.dyrast();

        assertThat(billig).isNotNull();
        assertThat(dyr).isNotNull();
        assertThat(billig.kr()).isLessThan(dyr.kr());
        // Ingen rad i tabellen får ligga utanför de två ytterligheterna
        assertThat(service.nationalAverageKr()).isBetween(billig.kr(), dyr.kr());
    }

    @Test
    void gratisraderRaknasInteSomBilligast() {
        // "Gratis (för kunder)" är ingen prisuppgift utan en annan sorts uppgift — räknas den
        // som 0 kr blir den alltid billigast, och faktaraden hade sagt att billigaste
        // laddningen kostar noll i stället för att peka ut det billigaste NÄTVERKET.
        assertThat(service.billigast().kr()).isGreaterThan(0);
    }

    @Test
    void visningsnamnetSkrivsSomNatverketStavarSig() {
        assertThat(OperatorPriceService.visningsnamn("lidl")).isEqualTo("Lidl");
        assertThat(OperatorPriceService.visningsnamn("circle k")).isEqualTo("Circle K");
        // Nycklar med egen stavning får inte bli "E.on" respektive "Incharge"
        assertThat(OperatorPriceService.visningsnamn("e.on")).isEqualTo("E.ON");
        assertThat(OperatorPriceService.visningsnamn("incharge")).isEqualTo("InCharge");
    }

    @Test
    void riksgenomsnittAvrundasTillTvaDecimaler() {
        double avg = service.nationalAverageKr();
        assertThat(Math.round(avg * 100) / 100.0).isEqualTo(avg);
    }

    // --- Priserna från CarAdvice nattrutin (2026-09-27) ---

    private static tools.jackson.databind.JsonNode priser(String json) throws Exception {
        return new tools.jackson.databind.ObjectMapper().readTree(json);
    }

    @Test
    void ettBelagtPrisLaggsOverReserven() throws Exception {
        int n = service.tillampa(priser("[{\"natverk\":\"IONITY\",\"pris\":\"~6,49 kr/kWh\"}]"));
        assertThat(n).isEqualTo(1);
        assertThat(service.getApproxPrice("IONITY GmbH", null)).isEqualTo("~6,49 kr/kWh");
        // resten står kvar på reserven
        assertThat(service.getApproxPrice("Tesla", null)).isEqualTo(TESLA_DAG);
    }

    @Test
    void enFellasningSlarAldrigIgenom() throws Exception {
        service.tillampa(priser("""
            [{"natverk":"ionity","pris":"~0,69 kr/kWh"},
             {"natverk":"lidl","pris":"~29,90 kr/kWh"},
             {"natverk":"tesla","pris":"se appen"},
             {"natverk":"mer","pris":"~12,00 kr/kWh"}]"""));
        // 0,69 är under golvet, 29,90 över taket, "se appen" inget pris, 12,00 ett hopp på 92 %
        assertThat(service.getApproxPrice("IONITY", null)).isEqualTo("~6,96 kr/kWh");
        assertThat(service.getApproxPrice("Lidl", null)).isEqualTo("~5,80 kr/kWh");
        assertThat(service.getApproxPrice("Tesla", null)).isEqualTo(TESLA_DAG);
        assertThat(service.getApproxPrice("Mer", null)).isEqualTo("~6,24 kr/kWh");
    }

    @Test
    void ettNyttNatverkLaggsSistSaSpecifikaNycklarVinnerFortfarande() throws Exception {
        service.tillampa(priser("[{\"natverk\":\"okq8\",\"pris\":\"~5,49 kr/kWh\"}]"));
        assertThat(service.getApproxPrice("OKQ8 Laddning", null)).isEqualTo("~5,49 kr/kWh");
        assertThat(service.getApproxPrice("Kungsbacka Volvo", null)).isEqualTo("~6,35 kr/kWh");
    }

    @Test
    void ytterligheternaFoljerDeAktuellaPriserna() throws Exception {
        service.tillampa(priser("[{\"natverk\":\"lidl\",\"pris\":\"~2,49 kr/kWh\"}]"));
        assertThat(service.billigast().kr()).isEqualTo(2.49);
    }

    @Test
    void platsprisGarForeNatverketOchVisarNarDetSags() throws Exception {
        int n = service.tillampaPlatser(priser("""
                [{"plats":"sankt gertrudsgatan","pris":"~5,23 kr/kWh","kontrollerad":"2026-12-21","gammal":false},
                 {"plats":"p-hus","pris":"~5,00 kr/kWh","kontrollerad":"2026-12-21"},
                 {"plats":"kungsmässan","pris":"billigt","kontrollerad":"2026-12-21"}]"""));
        assertThat(n).isEqualTo(1);
        assertThat(service.getApproxPrice("ChargeNode", "Kungsbacka - Sankt Gertrudsgatan 4"))
                .isEqualTo("~5,23 kr/kWh · sett 21 dec, platsägaren ändrar priset");
        assertThat(service.getApproxPrice("IONITY", "Kungsbacka E6")).doesNotContain("sett");
    }

    @Test
    void gammaltPlatsprisSagsUt() throws Exception {
        service.tillampaPlatser(priser("""
                [{"plats":"sankt gertrudsgatan","pris":"~5,23 kr/kWh","kontrollerad":"2026-10-01","gammal":true}]"""));
        assertThat(service.getApproxPrice(null, "Sankt Gertrudsgatan")).endsWith("(gammal uppgift)");
    }

    @Test
    void teslasPrisFoljerKlockan() {
        assertThat(service.getApproxPrice("Tesla", "Tesla Supercharger Kungsbacka")).isEqualTo(TESLA_DAG);
        service.sattKlocka(java.time.Clock.fixed(java.time.Instant.parse("2026-12-21T02:30:00Z"), java.time.ZoneId.of("Europe/Stockholm")));
        assertThat(service.getApproxPrice("Tesla", null))
                .isEqualTo("~3,30 kr/kWh kl 00–09 · kl 09–20 6,10 · kl 20–24 4,80 · Tesla Member 2,40 (+125 kr/mån)");
        service.sattKlocka(java.time.Clock.fixed(java.time.Instant.parse("2026-12-21T21:00:00Z"), java.time.ZoneId.of("Europe/Stockholm")));
        assertThat(service.getApproxPrice("Tesla", null)).startsWith("~4,80 kr/kWh kl 20–24");
    }
}
