package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;
import se.elitrobban.elbilsladdning.model.BilvideoSnapshot;
import se.elitrobban.elbilsladdning.repository.BilvideoRepository;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Fixturerna är kanalernas riktiga flöden, hämtade de datum som står i filnamnen. Alriks Bilars från
 * 2026-10-30 har 15 poster, varav 7 shorts.
 *
 * @author Robert Andersson Kopler
 */
class BilvideoServiceTest {

    private static String fil(String namn) throws Exception {
        try (InputStream in = BilvideoServiceTest.class.getResourceAsStream("/" + namn + ".xml")) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static BilvideoService.Kanal kanal(String namn) {
        return BilvideoService.KANALER.stream().filter(k -> k.namn().equals(namn)).findFirst().orElseThrow();
    }

    private static List<BilvideoService.Video> las(String namn, String fil, String idag) throws Exception {
        return BilvideoService.parse(kanal(namn), fil(fil), LocalDate.parse(idag));
    }

    /** En tjänst där bara kanalerna i kartan svarar, och urvalet är det givna (null = svarar inte). */
    private static BilvideoService tjanst(BilvideoRepository repo, Map<String, String> floden, String urval) {
        return new BilvideoService(repo) {
            @Override String hamta(Kanal k) {
                if (!floden.containsKey(k.namn())) throw new IllegalStateException("HTTP 404");
                return floden.get(k.namn());
            }
            @Override String hamtaUrval() {
                if (urval == null) throw new IllegalStateException("HTTP 503");
                return urval;
            }
        };
    }

    /** Ett flöde med ett klipp per dag bakåt från i dag: klockan i tjänsten är verklig. */
    private static String flode(String prefix, int antal) {
        StringBuilder x = new StringBuilder("<feed xmlns=\"http://www.w3.org/2005/Atom\""
                + " xmlns:yt=\"http://www.youtube.com/xml/schemas/2015\">");
        for (int i = 0; i < antal; i++) {
            String id = prefix + "0".repeat(11 - prefix.length() - String.valueOf(i).length()) + i;
            x.append("<entry><yt:videoId>").append(id).append("</yt:videoId><title>Nya Tesla ").append(i).append("</title>")
                    .append("<link rel=\"alternate\" href=\"https://www.youtube.com/watch?v=").append(id).append("\"/><published>")
                    .append(LocalDate.now().minusDays(i)).append("T10:00:00+00:00</published></entry>");
        }
        return x.append("</feed>").toString();
    }

    private static Map<String, String> allaKanaler(int antal) {
        Map<String, String> floden = new HashMap<>();
        int i = 0;
        for (var k : BilvideoService.KANALER) floden.put(k.namn(), flode("K" + i++, antal));
        return floden;
    }

    private static final String TOMT_URVAL = "{\"videor\":[],\"dolda\":[]}";

    @Test
    void deSenasteVanligaVideornaNyastForst() throws Exception {
        List<BilvideoService.Video> videor = las("Alriks Bilar", "alriks-bilar-rss-2026-10-30", "2026-10-30");

        assertThat(videor.get(0).id()).isEqualTo("rcq_ny8kZrA");
        assertThat(videor.get(0).titel()).isEqualTo("Därför är Volvos kris vår kris");
        assertThat(videor.get(0).datum()).isEqualTo("2026-10-29");
        assertThat(videor.get(0).kanal()).isEqualTo("Alriks Bilar");
        assertThat(videor.get(0).utvald()).isFalse();
        assertThat(videor).hasSize(8).extracting(BilvideoService.Video::id)
                .startsWith("rcq_ny8kZrA", "iXEylFm3HSQ", "IKg1Ft57tL8", "4TeI_LY4vlQ", "UYPUI7jzDTc");
    }

    @Test
    void shortsSorterasBort() throws Exception {
        assertThat(las("Alriks Bilar", "alriks-bilar-rss-2026-10-30", "2026-10-30"))
                .noneMatch(v -> v.titel().contains("#shorts"))
                .extracting(BilvideoService.Video::id)
                .doesNotContain("8nSOnPLHu1g", "0WribbH_Ba0", "qPfYXqrm3eU");
    }

    @Test
    void shortUtanTitelmarkeringKannsIgenPaLanken() {
        String xml = """
                <feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
                  <entry><yt:videoId>AAAAAAAAAAA</yt:videoId><title>Kort klipp</title>
                    <link rel="alternate" href="https://www.youtube.com/shorts/AAAAAAAAAAA"/>
                    <published>2026-10-30T11:04:29+00:00</published></entry>
                  <entry><yt:videoId>BBBBBBBBBBB</yt:videoId><title>Långt test</title>
                    <link rel="alternate" href="https://www.youtube.com/watch?v=BBBBBBBBBBB"/>
                    <published>2026-10-29T23:30:00+00:00</published></entry>
                </feed>""";
        List<BilvideoService.Video> videor = BilvideoService.parse(kanal("Alriks Bilar"), xml, LocalDate.of(2026, 10, 30));
        assertThat(videor).extracting(BilvideoService.Video::id).containsExactly("BBBBBBBBBBB");
        // 23:30 UTC är redan nästa dag i Sverige
        assertThat(videor.get(0).datum()).isEqualTo("2026-10-30");
    }

    @Test
    void ettSvarUtanPosterRaknasSomFel() {
        // Annars hade en felsida med status 200 tömt kanalen i stället för att visa den sparade listan.
        for (String xml : List.of("<html>inte ett flöde</html>", ""))
            assertThatThrownBy(() -> BilvideoService.parse(kanal("Alriks Bilar"), xml, LocalDate.of(2026, 12, 19)))
                    .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void enKanalFyllerInteHelaVaggenOchGamlaKlippFallerBort() throws Exception {
        assertThat(las("Elbilsmagasinet", "elbilsmagasinet-rss-2026-12-19", "2026-12-19"))
                .hasSize(BilvideoService.ANTAL_PER_KANAL);
        assertThat(las("Elbilsmagasinet", "elbilsmagasinet-rss-2026-12-19", "2027-03-01")).isEmpty();
    }

    @Test
    void kanalernasFastaTillaggStryksUrTitlarna() throws Exception {
        assertThat(las("BilTV med Perstad", "biltv-perstad-rss-2026-12-19", "2026-12-19"))
                .hasSize(BilvideoService.ANTAL_PER_KANAL)
                .noneMatch(v -> v.titel().contains("TrafikMagasinet") || v.titel().contains("Perstad"))
                .extracting(BilvideoService.Video::titel).contains("Varför käkar elbilen däck?");
        assertThat(kanal("Blocket").rensa("Hyundai Ioniq 3 | Blocket Bilguiden | Joakim Dyredand")).isEqualTo("Hyundai Ioniq 3");
        assertThat(kanal("BilTV med Perstad").rensa("TrafikMagasinet, BilTV med Perstad"))
                .isEqualTo("TrafikMagasinet, BilTV med Perstad");
    }

    @Test
    void kanalernaHarUnikaOchGiltigaId() {
        assertThat(BilvideoService.KANALER).allSatisfy(k -> assertThat(k.id()).matches("UC[A-Za-z0-9_-]{22}"));
        assertThat(BilvideoService.KANALER).extracting(BilvideoService.Kanal::id).doesNotHaveDuplicates();
        assertThat(BilvideoService.KANALER).extracting(BilvideoService.Kanal::namn).doesNotHaveDuplicates();
    }

    @Test
    void vaggenHarHogstFemtioKlippOchUrvaletFarAlltidPlats() {
        // Utvalt men äldre än allt annat: det ska ändå vara kvar.
        String urval = "{\"videor\":[{\"id\":\"-xCzo-8sPpE\",\"titel\":\"Li Auto\",\"kanal\":\"Autogefühl\",\"datum\":\""
                + LocalDate.now().minusDays(40) + "\",\"text\":\"5D-bio\"}],\"dolda\":[],\"titlar\":{\"-xCzo-8sPpE\":\"Test av Li Auto\"}}";

        List<BilvideoService.Video> videor = tjanst(mock(BilvideoRepository.class), allaKanaler(15), urval).senaste().videor();

        assertThat(videor).hasSize(BilvideoService.ANTAL_TOTALT);
        assertThat(videor).extracting(BilvideoService.Video::id).contains("-xCzo-8sPpE", "z1AENQtVddg").doesNotHaveDuplicates();
        List<BilvideoService.Video> fore = videor.subList(0, videor.size() - BilvideoService.UTVALDA.size());
        assertThat(fore).extracting(BilvideoService.Video::datum).isSortedAccordingTo(Comparator.reverseOrder());
        assertThat(videor.subList(fore.size(), videor.size())).containsExactlyElementsOf(BilvideoService.UTVALDA);
    }

    @Test
    void utvaldaKommerEfterDeSenasteOchDubbleras() {
        BilvideoService.Video senaste = new BilvideoService.Video("rcq_ny8kZrA", "Volvo", "Alriks Bilar", "2026-10-29", false);
        List<BilvideoService.Video> alla = BilvideoService.medUtvalda(List.of(senaste));

        assertThat(alla).hasSize(1 + BilvideoService.UTVALDA.size());
        assertThat(alla.get(0)).isEqualTo(senaste);
        assertThat(alla.subList(1, alla.size())).allMatch(BilvideoService.Video::utvald);
        assertThat(alla).extracting(BilvideoService.Video::id).contains("z1AENQtVddg", "G4SfUar-MVw");

        // En utvald video som redan står bland de senaste visas bara en gång.
        BilvideoService.Video sammaSomUtvald = new BilvideoService.Video("z1AENQtVddg", "Test", "Alriks Bilar", "2026-08-31", false);
        assertThat(BilvideoService.medUtvalda(List.of(sammaSomUtvald)))
                .filteredOn(v -> v.id().equals("z1AENQtVddg")).hasSize(1);
    }

    @Test
    void utvaldaHarGiltigaIdOchDatum() {
        assertThat(BilvideoService.UTVALDA).allSatisfy(v -> {
            assertThat(v.id()).matches("[A-Za-z0-9_-]{11}");
            assertThat(v.datum()).matches("\\d{4}-\\d{2}-\\d{2}");
            assertThat(v.utvald()).isTrue();
        });
    }

    @Test
    void allaFlodenNereUtanReservGerBaraDeUtvalda() {
        BilvideoRepository repo = mock(BilvideoRepository.class);
        when(repo.findById(BilvideoSnapshot.ENDA_ID)).thenReturn(Optional.empty());

        BilvideoService.Videolista lista = tjanst(repo, Map.of(), null).senaste();
        assertThat(lista.videor()).hasSize(BilvideoService.UTVALDA.size()).allMatch(BilvideoService.Video::utvald);
        verify(repo, never()).save(any());
    }

    @Test
    void enKanalNereVisarSinSparadeListaOchDeAndraSinaNya() {
        BilvideoRepository repo = mock(BilvideoRepository.class);
        when(repo.findById(BilvideoSnapshot.ENDA_ID)).thenReturn(Optional.of(new BilvideoSnapshot(
                "[{\"id\":\"rcq_ny8kZrA\",\"titel\":\"Därför är Volvos kris vår kris\",\"kanal\":\"Alriks Bilar\","
                        + "\"datum\":\"2026-10-29\",\"utvald\":false}]", Instant.parse("2026-10-30T08:00:00Z"))));

        List<BilvideoService.Video> videor = tjanst(repo, Map.of("Allt om Elbil", flode("AOE", 2)), TOMT_URVAL)
                .senaste().videor();

        assertThat(videor).extracting(BilvideoService.Video::id).contains("rcq_ny8kZrA", "AOE00000000", "AOE00000001");
        // Reserven sparades före 2026-11-10 och saknar försäljningsflaggan: den ska läsas som false.
        assertThat(videor).filteredOn(v -> v.id().equals("rcq_ny8kZrA")).noneMatch(BilvideoService.Video::forsaljning);
    }

    @Test
    void lyckadLasningSparasSomReservOchCachas() {
        BilvideoRepository repo = mock(BilvideoRepository.class);
        Map<String, String> floden = allaKanaler(3);
        BilvideoService service = tjanst(repo, floden, TOMT_URVAL);
        int antal = service.senaste().videor().size();
        floden.clear();   // ett nytt anrop inom sex timmar läser inte flödena igen

        assertThat(service.senaste().videor()).hasSize(antal);
        verify(repo).save(any(BilvideoSnapshot.class));
    }

    // ---------- Månadens försäljningsvideor ur Studio Esses flöde (2026-11-10) ----------

    private static List<String> forsaljning(String fil, String idag) throws Exception {
        return las("Studio Esse", "studio-esse-rss-" + fil, idag).stream()
                .filter(BilvideoService.Video::forsaljning).map(BilvideoService.Video::id).toList();
    }

    @Test
    void forsaljningsvideornaHittasIRiktigaFloden() throws Exception {
        assertThat(forsaljning("2026-11-10", "2026-11-10")).containsExactly("3dHcq44U1q8");
        // Q3-videon är statistik, "Sveriges mest sålda pickup" är en provkörning.
        assertThat(forsaljning("2026-10-11", "2026-10-11")).containsExactly("lCeDshCo5XY");
        // "Mest sålda elbilarna i november 2026: …" bar inget av de gamla orden.
        assertThat(forsaljning("2026-12-04", "2026-12-04")).hasSize(1);
        assertThat(BilvideoService.FORSALJNING.matcher("Mest sålda elbilarna i världen").find()).isFalse();
        assertThat(BilvideoService.FORSALJNING.matcher("Sveriges mest sålda pickup blir elektrifierad (och POV-körs)").find()).isFalse();
        assertThat(BilvideoService.FORSALJNING.matcher("Kia EV 5 – bäst är billigast").find()).isFalse();
    }

    @Test
    void forsaljningsvideonFallerBortNarDenBlivitGammal() throws Exception {
        // 2026-11-04 + 40 dagar = 2026-12-14: dagen efter står den inte kvar.
        assertThat(forsaljning("2026-11-10", "2026-12-14")).containsExactly("3dHcq44U1q8");
        assertThat(forsaljning("2026-11-10", "2026-12-15")).isEmpty();
    }

    @Test
    void oktobersVideoArBortaNarNovembersKommit() throws Exception {
        // Flödet 2026-12-13: användaren såg oktobers "Nu får Volvo lugna ner sig" bredvid novembers.
        assertThat(las("Studio Esse", "studio-esse-rss-2026-12-13", "2026-12-13")).extracting(BilvideoService.Video::id)
                .contains("cRoIjlY2Iyw", "Ytp3B6lzKsg", "I6hfOqnkhwA").doesNotContain("3dHcq44U1q8");
        assertThat(forsaljning("2026-12-13", "2026-12-13")).containsExactly("I6hfOqnkhwA");
    }

    @Test
    void ingenForsaljningsvideoLiggerKvarSomUtvald() {
        // De två oktobervideorna stod för hand i UTVALDA några timmar 2026-11-10. Nu kommer de ur
        // flödet, och en utvald dubblett hade legat kvar i månader efter att den blivit gammal.
        assertThat(BilvideoService.UTVALDA).noneMatch(v -> BilvideoService.FORSALJNING.matcher(v.titel()).find());
    }

    private static final String URVAL = """
            {"videor":[
              {"id":"Ic9g3OcJcCM","titel":"Titeln i urvalet","kanal":"Alriks Bilar","datum":"2026-12-17","text":"Podden Varför? Därför!"},
              {"id":"-xCzo-8sPpE","titel":"Li Auto L8 Livis","kanal":"Autogefühl","datum":"2026-12-09","text":"5D-bio"},
              {"id":"trasigt","titel":"T","kanal":"K","datum":"2026-12-09","text":"x"}],
             "dolda":["UdNmU7t2-2g"],"titlar":{"-xCzo-8sPpE":"Test av Li Auto L8"}}""";

    @Test
    void autogefuhlGerBaraElbilarna() throws Exception {
        assertThat(las("Autogefühl", "autogefuhl-rss-2026-12-19", "2026-12-19"))
                .extracting(BilvideoService.Video::id)
                // E-T16, Li Auto i nyheterna, Ioniq 3 och L8 - inte Geely K011 eller Octavia Hybrid, inga shorts
                .containsExactly("MviP2oiD3WU", "MPpxY2hrre8", "n7P4ti6jNmA", "-xCzo-8sPpE");
    }

    @Test
    void elbilsfiltretMotRiktigaTitlar() {
        for (String ja : List.of("Xpeng G6 driving REVIEW - still this or is now the cheaper L03 way to go?",
                "Polestar 4 SUV driving REVIEW", "Better than VW ID. Polo & Kia EV2?", "Audi A2 e-tron", "BMW iX3 REVIEW"))
            assertThat(BilvideoService.ELBIL.matcher(ja).find()).as(ja).isTrue();
        for (String nej : List.of("The 2027 BMW M3 is the CRAZIEST car I've ever driven!!", "Mercedes E-Class REVIEW",
                "Geely Monjaro driving REVIEW - now it's getting rough.", "Alfa brings back the V6 - and MUCH more!"))
            assertThat(BilvideoService.ELBIL.matcher(nej).find()).as(nej).isFalse();
        assertThat(BilvideoService.INTE_ELBIL.matcher("2027 Volvo XC60 T8 (long range PHEV) - time to go EV?").find()).isTrue();
    }

    @Test
    void nattrutinensUrvalLyfterFramDoljerOchGerTextrad() {
        BilvideoService service = new BilvideoService(mock(BilvideoRepository.class));
        BilvideoService.Video trump = new BilvideoService.Video("Ic9g3OcJcCM", "Titeln ur flödet", "Alriks Bilar", "2026-12-17", false);
        BilvideoService.Video gammalVolvo = new BilvideoService.Video("UdNmU7t2-2g", "Min 26 år gamla Volvo", "Alriks Bilar", "2026-12-08", false);

        List<BilvideoService.Video> ut = BilvideoService.medUrval(List.of(trump, gammalVolvo), service.parseUrval(URVAL));

        assertThat(ut).extracting(BilvideoService.Video::id).containsExactly("Ic9g3OcJcCM", "-xCzo-8sPpE");
        assertThat(ut.get(0).titel()).isEqualTo("Titeln ur flödet");
        assertThat(ut.get(0).utvald()).isFalse();
        assertThat(ut.get(0).text()).isEqualTo("Podden Varför? Därför!");
        assertThat(ut.get(1).utvald()).isTrue();
        assertThat(ut.get(1).titel()).as("sajten är på svenska").isEqualTo("Test av Li Auto L8");
    }

    @Test
    void engelskaTitlarVisasForstNarDeArOversatta() {
        BilvideoService.Video ny = new BilvideoService.Video("n7P4ti6jNmA", "all-new Hyundai Ioniq 3 REVIEW", "Autogefühl", "2026-12-12", false);
        assertThat(BilvideoService.medUrval(List.of(ny), BilvideoService.Urval.TOMT)).isEmpty();
        assertThat(BilvideoService.medUrval(List.of(ny), new BilvideoService.Urval(List.of(), java.util.Set.of(),
                java.util.Map.of("n7P4ti6jNmA", "Test av Hyundai Ioniq 3")))).extracting(BilvideoService.Video::titel)
                .containsExactly("Test av Hyundai Ioniq 3");
    }
}
