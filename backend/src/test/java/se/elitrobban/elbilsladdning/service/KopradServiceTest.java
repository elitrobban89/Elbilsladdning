package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;
import se.elitrobban.elbilsladdning.model.EvValueRetentionEntry;
import se.elitrobban.elbilsladdning.repository.EvValueRetentionRepository;
import tools.jackson.databind.ObjectMapper;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Köpunderlaget till chatten: budget ur fritext, bilar som ryms och passar, tester och värdetapp.
 *
 * @author Robert Andersson Kopler
 */
@ExtendWith(MockitoExtension.class)
class KopradServiceTest {

    @Mock
    private EvValueRetentionRepository varden;

    private KopradService koprad;
    private final Map<String, EvBegagnatpris> beg = new HashMap<>();

    private static CarSpec bil(String namn, int km, int kr) {
        return new CarSpec(namn, 11, 150, List.of("ccs"), 60, km, kr);
    }

    // Namn och priser från drift 2026-12-19
    private static final List<CarSpec> BILAR = List.of(
            bil("Škoda Enyaq iV 80", 520, 600_000), bil("Škoda Enyaq iV 60", 400, 500_000),
            bil("Tesla Model Y", 455, 550_000), bil("Volkswagen ID.4", 570, 500_000),
            bil("Renault Zoe ZE40 41 kWh", 300, 290_000), bil("Dacia Spring 65", 225, 180_000),
            bil("Tesla Model 3 Long Range 82 kWh", 614, 500_000),
            bil("Hyundai INSTER Long Range", 370, 299_000), bil("Kia EV3 Standard Range", 436, 429_900),
            bil("MG4 Long Range", 450, 360_000));

    private void annonser(String bil, int tkr, String niva) {
        beg.put(bil, new EvBegagnatpris(bil, 10, tkr * 1000, tkr * 1000, tkr * 1000, 2021, 2025, 0L, niva, 3));
    }

    @BeforeEach
    void setUp() {
        koprad = new KopradService(varden);
        annonser("Škoda Enyaq iV 80", 390, "version");
        annonser("Škoda Enyaq iV 60", 281, "version");
        annonser("Tesla Model Y", 393, "version");
        annonser("Volkswagen ID.4", 388, "modell");
        annonser("Renault Zoe ZE40 41 kWh", 113, "version");
        annonser("Tesla Model 3 Long Range 82 kWh", 360, "version");
        koprad.sattTestade(List.of(
                new KopradService.Testad("Hyundai INSTER Long Range", "Hyundai Inster", "Småbil", 4.0, "M3", "2025-06", null),
                new KopradService.Testad("Kia EV3 Standard Range", "Kia EV3", "Kompakt", 4.5, "M3", "2026-05", null),
                new KopradService.Testad("MG4 Long Range", "MG4", "Halvkombi", null, "Vår bildatabas", "", null)));
    }

    private String fraga(String... nyastForst) {
        return koprad.block(List.of(nyastForst), BILAR, beg);
    }

    @Test
    void budgetenLasesUrFritext() {
        assertThat(KopradService.budgetTkr("Max 400 000 kr.")).isEqualTo(400);
        assertThat(KopradService.budgetTkr("400000")).isEqualTo(400);
        assertThat(KopradService.budgetTkr("runt 350 tkr")).isEqualTo(350);
        assertThat(KopradService.budgetTkr("250k")).isEqualTo(250);
        assertThat(KopradService.budgetTkr("en halv, typ 0,5 miljoner")).isEqualTo(500);
        assertThat(KopradService.budgetTkr("mellan 300 000 och 400 000")).isEqualTo(400);
    }

    @Test
    void korstrackaOchRackviddArInteBudget() {
        assertThat(KopradService.budgetTkr("jag kör 15 000 mil")).isNull();
        assertThat(KopradService.budgetTkr("en med 50 kW och 400 km räckvidd")).isNull();
        assertThat(KopradService.budgetTkr("hur är Audi Q4?")).isNull();
    }

    @Test
    void familjenFarFamiljebilarOchAldrigSmabilar() {
        // 2026-12-19 föreslogs Dacia Spring och Renault Zoe på exakt den här frågan
        String b = fraga("Vilken elbil ska jag köpa till familjen? Max 400 000 kr.");
        String forslag = b.substring(0, b.indexOf("TESTADE"));
        assertThat(forslag)
                .contains("400 tkr FÖR FAMILJ")
                .contains("Begagnad Škoda Enyaq iV 80 (familjebil): ~390 tkr i snitt på Blocket, 520 km WLTP (~442 km i verkligheten), batteri 60 kWh")
                .contains("Tesla Model Y")
                .contains("Ny MG4 (halvkombi): ca 360 tkr")
                .doesNotContain("Zoe").doesNotContain("Spring").doesNotContain("Inster");
        assertThat(forslag.indexOf("Enyaq")).isLessThan(forslag.indexOf("Model 3"));
    }

    @Test
    void enModellNamnsEnGangMedVersionenSomRackerLangst() {
        assertThat(fraga("köpa familjebil 400 tkr")).contains("Enyaq iV 80").doesNotContain("Enyaq iV 60");
        assertThat(fraga("köpa familjebil 300 tkr")).contains("Enyaq iV 60").doesNotContain("Enyaq iV 80");
    }

    @Test
    void modellsnittetRackerInteForEttForslag() {
        assertThat(fraga("köpa familjebil 400 tkr")).doesNotContain("Volkswagen ID.4");
    }

    @Test
    void bilStraxOverBudgetenMarks() {
        assertThat(fraga("Max 400 000 kr till en ny elbil")).contains("ÖVER BUDGET, säg det om du nämner den: ny Kia EV3");
    }

    @Test
    void budgetenFranForraFraganGallerIFoljdfragan() {
        assertThat(fraga("och begagnat?", "max 400 000 till familjen")).contains("400 tkr FÖR FAMILJ");
        assertThat(fraga("höj till 500 000", "max 400 000")).contains("BUDGETEN 500 tkr");
    }

    @Test
    void baraRiktigaTesterListas() {
        assertThat(fraga("vilken elbil är bäst i test?"))
                .contains("Kia EV3 (kompakt): 4,5 av 5 hos M3, 2026-05")
                .doesNotContain("FÖRSLAG INOM").doesNotContain("Vår bildatabas");
    }

    @Test
    void vardetappetKommerUrMatningenMedBastForst() {
        EvValueRetentionEntry lag = varde("Audi e-tron 55", 38, 28), hog = varde("Volkswagen ID.4", 55, 21),
                tunn = varde("Tunn", 90, 2);
        when(varden.findAllByOrderByRetentionPctAsc()).thenReturn(List.of(lag, hog, tunn));
        String b = fraga("Vilken håller värdet bäst?");
        assertThat(b).contains("INTE att den håller värdet bättre")
                .contains("årsmodell 2021 (" + (java.time.LocalDate.now().getYear() - 2021) + " år gammal): 55 % kvar").doesNotContain("Tunn");
        assertThat(b.indexOf("Volkswagen ID.4")).isLessThan(b.indexOf("Audi e-tron 55"));
    }

    private static EvValueRetentionEntry varde(String modell, int procent, int annonser) {
        EvValueRetentionEntry e = mock(EvValueRetentionEntry.class, org.mockito.Mockito.withSettings().strictness(org.mockito.quality.Strictness.LENIENT));
        when(e.getModel()).thenReturn(modell);
        when(e.getModelYear()).thenReturn(2021);
        when(e.getRetentionPct()).thenReturn(procent);
        when(e.getAdCount()).thenReturn(annonser);
        return e;
    }

    @Test
    void pendlingenRaknasAvKoden() {
        assertThat(KopradService.kmPerDag("Passar Kia EV3 för pendling 6 mil om dagen?")).isEqualTo(60);
        assertThat(KopradService.kmPerDag("kör 45 km per dag")).isEqualTo(45);
        assertThat(KopradService.kmPerDag("jag kör 1500 mil om året")).isNull();
        // 436 km WLTP: 222 km på 20–80 %, och veckan är 300 km
        assertThat(KopradService.pendling(bil("Kia EV3 Standard Range", 436, 1), 60)).contains("2 gånger i veckan");
        assertThat(KopradService.pendling(bil("Kia EV3 Long Range", 605, 1), 60)).contains("en gång i veckan");
    }

    @Test
    void namndBilFarLaddtidOchPendlingUtraknad() {
        String b = new GroqService().namndaBilarBlock(
                List.of(Map.of("role", "user", "content", "Passar Kia EV3 för pendling 6 mil om dagen?")), BILAR);
        assertThat(b).contains("hemma med 11 kW laddbox 20–80 % på").contains("2 gånger i veckan");
    }

    @Test
    void laddfragaGerIngetKopunderlag() {
        assertThat(fraga("Var laddar jag snabbast i närheten?")).isEmpty();
    }

    @Test
    void listanTolkasUrCarAdviceSvar() {
        var lista = KopradService.tolka(new ObjectMapper().readTree("""
                {"bilar":[{"lista":"basta","klass":"Småbil","bil":"Hyundai INSTER Long Range","visa":"Hyundai Inster","betyg":4.0,
                  "kalla":"M3","testad":"2025-06","prisKr":null},
                 {"lista":"budget","klass":"Småbil","bil":"Hyundai INSTER Long Range","visa":"Hyundai Inster","betyg":4.0,
                  "kalla":"M3","testad":"2025-06","prisKr":null},
                 {"lista":"budget","klass":"Halvkombi","bil":"MG4 Long Range","visa":"MG4","betyg":null,"kalla":"Vår bildatabas",
                  "testad":null,"prisKr":360000}]}"""));
        assertThat(lista).hasSize(2);
        assertThat(lista.get(1).testad()).isEmpty();
        assertThat(lista.get(1).prisKr()).isEqualTo(360_000);
    }

    @Test
    void chattpromptenHarIngaFastaBilforslagEllerCitat() {
        GroqService groq = new GroqService();
        String p = groq.buildChatSystemPrompt(BILAR);
        assertThat(p).doesNotContain("Zoe (50").doesNotContain("Teknikens Värld").doesNotContain("e-Golf")
                .contains("Gör aldrig en tabell").contains("Fråga inte efter budget först");
    }

    @Test
    void underlagetFoljerMedIChattensPrompt() {
        GroqService groq = new GroqService();
        ReflectionTestUtils.setField(groq, "koprad", koprad);
        String p = ReflectionTestUtils.invokeMethod(groq, "byggSysPrompt",
                List.of(Map.of("role", "user", "content", "elbil till familjen, max 400 000")), BILAR, "");
        assertThat(p).contains("FÖRSLAG INOM BUDGETEN 400 tkr FÖR FAMILJ");
    }
}
