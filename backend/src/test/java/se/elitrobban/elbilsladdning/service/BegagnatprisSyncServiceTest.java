package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;
import se.elitrobban.elbilsladdning.repository.EvBegagnatprisRepository;
import se.elitrobban.elbilsladdning.scraper.BlocketUsedPriceClient;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

/**
 * Begagnatpriserna per version (2026-12-13). Versionerna och annonstexterna är de riktiga ur
 * billistan och Blocket samma dag: "Acenta 39kWh", "R110 52 kWh", "Standard Range Plus".
 *
 * <p>Proven låser två saker. Att en annons hamnar på rätt version — och på ingen när den inte
 * säger något, eller är en version som inte finns i listan. Och vad det kostar Blocket: en sökning
 * per modell, inga anrop för färska rader, och ett Blocket som inte svarar stoppar körningen.
 *
 * @author Robert Andersson Kopler
 */
class BegagnatprisSyncServiceTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final AtomicInteger ID = new AtomicInteger();

    private BlocketUsedPriceClient blocket;
    private CarSpecService cars;
    private EvBegagnatprisRepository repo;
    private BegagnatprisSyncService synk;

    private static CarSpec bil(String namn, double kwh, int km, int pris) {
        return new CarSpec(namn, 11, 100, List.of("CCS"), kwh, km, pris);
    }

    private static JsonNode annons(String make, String model, int pris, String spec, Integer rackvidd) {
        return annons(make, model, pris, spec, rackvidd, 2020);
    }

    private static JsonNode annons(String make, String model, int pris, String spec, Integer rackvidd, int ar) {
        return JSON.readTree("{\"id\":\"a" + ID.incrementAndGet() + "\",\"make\":\"" + make + "\",\"model\":\"" + model
                + "\",\"fuel\":\"El\",\"price\":{\"amount\":" + pris + "},\"year\":" + ar + ",\"mileage\":5000"
                + ",\"model_specification\":\"" + spec + "\""
                + (rackvidd == null ? "" : ",\"driving_range\":" + rackvidd) + "}");
    }

    private static final List<CarSpec> LEAF = List.of(
            bil("Nissan Leaf", 75.1, 624, 448_000), bil("Nissan Leaf 24 kWh", 24, 120, 0),
            bil("Nissan Leaf 30 kWh", 30, 150, 0), bil("Nissan Leaf 40 kWh", 40, 270, 0),
            bil("Nissan Leaf e+ 62 kWh", 62, 385, 0));

    private static final List<CarSpec> MODEL_3 = List.of(
            bil("Tesla Model 3", 60, 534, 499_000), bil("Tesla Model 3 Long Range 82 kWh", 82, 614, 0),
            bil("Tesla Model 3 Performance (Highland)", 79, 600, 673_000),
            bil("Tesla Model 3 Premium AWD (Highland)", 79, 660, 586_000),
            bil("Tesla Model 3 Premium RWD (Highland)", 79, 750, 529_000),
            bil("Tesla Model 3 RWD (Highland)", 60, 534, 425_000),
            bil("Tesla Model 3 Standard Range Plus 55 kWh", 55.4, 430, 0));

    private static final List<CarSpec> ZOE = List.of(
            bil("Renault Zoe", 50, 395, 270_000), bil("Renault Zoe 22 kWh", 22, 130, 0),
            bil("Renault Zoe ZE40 41 kWh", 41, 300, 0));

    @BeforeEach
    void setUp() {
        blocket = mock(BlocketUsedPriceClient.class);
        cars = mock(CarSpecService.class);
        repo = mock(EvBegagnatprisRepository.class);
        synk = new BegagnatprisSyncService(blocket, cars, repo);
        synk.pausMs = 0;
        synk.sidpausMs = 0;
    }

    // --- Vilken version annonsen gäller ---

    @Test
    void batterietIVersionstextenValjerVersionen() {
        assertThat(BegagnatprisSyncService.versionerFor(annons("Nissan", "Leaf", 220_000, "62 kWh Tekna BOSE", 385), LEAF))
                .containsExactly("Nissan Leaf e+ 62 kWh");
        // Nissan säljer 40 kWh-batteriet som "39kWh" — inom toleransen.
        assertThat(BegagnatprisSyncService.versionerFor(annons("Nissan", "Leaf", 159_000, "Acenta 39kWh", null), LEAF))
                .containsExactly("Nissan Leaf 40 kWh");
    }

    @Test
    void rackviddenValjerVersionenNarTextenInteSagerNagot() {
        assertThat(BegagnatprisSyncService.versionerFor(annons("Nissan", "Leaf", 139_900, "undefined", 270), LEAF))
                .containsExactly("Nissan Leaf 40 kWh");
    }

    @Test
    void ingenSignalGerAllaVersioner() {
        assertThat(BegagnatprisSyncService.versionerFor(annons("Nissan", "Leaf", 199_900, "Apple Carplay / 360° kamera", null), LEAF))
                .hasSize(LEAF.size());
    }

    @Test
    void ettBatteriSomInteFinnsIListanGerIngenVersion() {
        assertThat(BegagnatprisSyncService.versionerFor(annons("Nissan", "Leaf", 180_000, "48 kWh", null), LEAF)).isEmpty();
    }

    @Test
    void versionsnamnetValjerVersionen() {
        assertThat(BegagnatprisSyncService.versionerFor(annons("Tesla", "Model 3", 300_000, "Standard Range Plus", null), MODEL_3))
                .containsExactly("Tesla Model 3 Standard Range Plus 55 kWh");
        assertThat(BegagnatprisSyncService.versionerFor(annons("Tesla", "Model 3", 330_000, "Long Range AWD Pano Drag", null), MODEL_3))
                .containsExactly("Tesla Model 3 Long Range 82 kWh");
    }

    @Test
    void raderForBilarSomInteFinnsLangreTasBort() {
        when(cars.getCars()).thenReturn(List.of(bil("MG ZS EV Long Range", 72.6, 440, 300_000)));
        long nu = System.currentTimeMillis();
        when(repo.findAll()).thenReturn(List.of(
                new EvBegagnatpris("MG ZS EV", 50, 173_000, 170_000, 129_800, 2020, 2022, nu),
                new EvBegagnatpris("MG ZS EV Long Range", 32, 237_000, 235_000, 199_000, 2021, 2024, nu, "version", BegagnatprisSyncService.METOD)));

        synk.synka();
        verify(repo).deleteAllById(List.of("MG ZS EV"));
    }

    @Test
    void enGammalPerformanceArIngenHighland() {
        // 2021 års Model 3 Performance säger samma ord som Highland-versionen, men Highland kom 2024.
        assertThat(BegagnatprisSyncService.versionerFor(annons("Tesla", "Model 3", 280_000, "Performance AWD Pano", 547, 2021), MODEL_3))
                .doesNotContain("Tesla Model 3 Performance (Highland)");
        assertThat(BegagnatprisSyncService.versionerFor(annons("Tesla", "Model 3", 480_000, "Performance AWD", 600, 2024), MODEL_3))
                .containsExactly("Tesla Model 3 Performance (Highland)");
        assertThat(BegagnatprisSyncService.forstaArsmodell("Tesla Model Y Premium RWD (Juniper - Tesla 4680)")).isEqualTo(2025);
        assertThat(BegagnatprisSyncService.forstaArsmodell("Renault Scenic E-Tech EV87 220hp (TU2025)")).isEqualTo(2025);
        assertThat(BegagnatprisSyncService.forstaArsmodell("Tesla Model 3 Long Range 82 kWh")).isNull();
    }

    @Test
    void ordSomUpprepasIAnnonsenGarBra() {
        // "M Sport M" — Set.of kastade på dubbletten och stoppade hela körningen efter BMW i3.
        List<CarSpec> i4 = List.of(bil("BMW i4 eDrive40", 81, 590, 0), bil("BMW i4 M50", 81, 520, 0));
        assertThat(BegagnatprisSyncService.versionerFor(annons("BMW", "i4", 450_000, "M50 M Sport M Sport Drag", null), i4))
                .containsExactly("BMW i4 M50");
    }

    @Test
    void ettFelIEnModellStopparInteResten() {
        when(cars.getCars()).thenReturn(List.of(bil("Marke0 Modell", 50, 400, 400_000), bil("Marke1 Modell", 50, 400, 400_000)));
        when(repo.findAll()).thenReturn(List.of());
        when(blocket.elbilsannonser(anyString(), anyInt(), anyInt())).thenReturn(List.of());
        when(repo.saveAll(anyList())).thenThrow(new IllegalStateException("trasig rad")).thenReturn(List.of());

        synk.synka();
        verify(repo, times(2)).saveAll(anyList());
    }

    @Test
    void mgZsEvLongRangeOchStandardRangeBlandasInteIhop() {
        List<CarSpec> mg = List.of(bil("MG ZS EV Long Range", 72.6, 440, 300_000), bil("MG ZS EV 44.5 kWh", 44.5, 263, 0));
        assertThat(BegagnatprisSyncService.versionerFor(annons("MG", "ZS", 254_800, "EV Long Range 70 kWh LUXURY Panorama", 440), mg))
                .containsExactly("MG ZS EV Long Range");
        assertThat(BegagnatprisSyncService.versionerFor(annons("MG", "ZS", 249_900, "| 2,95% | Long Range Comfort", null), mg))
                .containsExactly("MG ZS EV Long Range");
        assertThat(BegagnatprisSyncService.versionerFor(annons("MG", "ZS", 139_900, "LUXURY 45 KWH", 263), mg))
                .containsExactly("MG ZS EV 44.5 kWh");
        // Den nyare Standard Range (51 kWh) finns inte i listan: "Range" får inte göra den till Long Range.
        assertThat(BegagnatprisSyncService.versionerFor(annons("MG", "ZS", 199_900, "Standard Range Comfort", null), mg))
                .hasSize(2);
    }

    // --- Priset per version ---

    @Test
    void versionMedTreAnnonserFarEgetSnittAnnarsModellens() {
        List<JsonNode> beg = List.of(
                annons("Renault", "Zoe", 150_000, "R110 52 kWh", null),
                annons("Renault", "Zoe", 160_000, "R110 52 kWh ZEN", null),
                annons("Renault", "Zoe", 170_000, "R135 52 kWh", null),
                annons("Renault", "Zoe", 120_000, "R90 41 kWh 92hk", null),
                annons("Renault", "Zoe", 130_000, "R110 41 kWh", null),
                annons("Renault", "Zoe", 100_000, "", null));

        List<EvBegagnatpris> rader = BegagnatprisSyncService.raknaGrupp(ZOE, List.of(), beg, 1L);

        EvBegagnatpris ze50 = rader.get(0), ze22 = rader.get(1), ze40 = rader.get(2);
        assertThat(ze50.getNiva()).isEqualTo("version");
        assertThat(ze50.getSnittKr()).isEqualTo(160_000);
        assertThat(ze50.getAntal()).isEqualTo(3);
        // Två annonser räcker inte: modellens snitt av alla sex står i stället, märkt "modell".
        assertThat(ze40.getNiva()).isEqualTo("modell");
        assertThat(ze40.getSnittKr()).isEqualTo(138_333);
        assertThat(ze22.getNiva()).isEqualTo("modell");
        assertThat(rader).allMatch(r -> r.getMetod() == BegagnatprisSyncService.METOD);
    }

    @Test
    void enModellMedEnVersionFarAllaAnnonser() {
        List<CarSpec> en = List.of(bil("MG ZS EV", 44.5, 320, 300_000));
        List<JsonNode> beg = List.of(annons("MG", "ZS", 150_000, "", null), annons("MG", "ZS", 160_000, "", null),
                annons("MG", "ZS", 170_000, "", null));

        EvBegagnatpris r = BegagnatprisSyncService.raknaGrupp(en, List.of(), beg, 1L).get(0);
        assertThat(r.getNiva()).isEqualTo("version");
        assertThat(r.getSnittKr()).isEqualTo(160_000);
    }

    // --- Vad det kostar Blocket ---

    @Test
    void flerVersionerBladdrarTillsSidanInteArFull() {
        when(cars.getCars()).thenReturn(ZOE);
        when(repo.findAll()).thenReturn(List.of());
        when(blocket.elbilsannonser(anyString(), eq(BlocketUsedPriceClient.SALES_FORM_NY), anyInt())).thenReturn(List.of());
        List<JsonNode> full = new ArrayList<>();
        for (int i = 0; i < 50; i++) full.add(annons("Renault", "Zoe", 150_000, "R110 52 kWh", null));
        when(blocket.elbilsannonser(anyString(), eq(BlocketUsedPriceClient.SALES_FORM_BEGAGNAD), eq(0))).thenReturn(full);
        when(blocket.elbilsannonser(anyString(), eq(BlocketUsedPriceClient.SALES_FORM_BEGAGNAD), eq(1)))
                .thenReturn(List.of(annons("Renault", "Zoe", 120_000, "41 kWh", null)));

        assertThat(synk.synka()).isEqualTo(3);
        verify(blocket).elbilsannonser("Renault Zoe", BlocketUsedPriceClient.SALES_FORM_BEGAGNAD, 1);
        verify(blocket, never()).elbilsannonser(anyString(), eq(BlocketUsedPriceClient.SALES_FORM_BEGAGNAD), eq(2));
    }

    @Test
    void enVersionLaserBaraForstaSidan() {
        when(cars.getCars()).thenReturn(List.of(bil("MG ZS EV", 44.5, 320, 300_000)));
        when(repo.findAll()).thenReturn(List.of());
        List<JsonNode> full = new ArrayList<>();
        for (int i = 0; i < 50; i++) full.add(annons("MG", "ZS", 150_000, "", null));
        when(blocket.elbilsannonser(anyString(), anyInt(), anyInt())).thenReturn(full);

        synk.synka();
        verify(blocket, never()).elbilsannonser(anyString(), anyInt(), eq(1));
    }

    @Test
    void farskaRaderMedSammaMetodHamtasInteIgen() {
        when(cars.getCars()).thenReturn(List.of(bil("MG ZS EV", 44.5, 320, 300_000)));
        when(repo.findAll()).thenReturn(List.of(new EvBegagnatpris("MG ZS EV", 50, 155_000, 154_900, 129_800,
                2020, 2022, System.currentTimeMillis() - 60_000, "version", BegagnatprisSyncService.METOD)));

        assertThat(synk.synka()).isZero();
        verify(blocket, never()).elbilsannonser(anyString(), anyInt(), anyInt());
    }

    @Test
    void raderRaknadeMedAldreMetodHamtasOm() {
        // De 332 raderna från första körningen 2026-12-13 var modellsnitt (metod saknas = 0).
        when(cars.getCars()).thenReturn(List.of(bil("MG ZS EV", 44.5, 320, 300_000)));
        when(repo.findAll()).thenReturn(List.of(new EvBegagnatpris("MG ZS EV", 50, 155_000, 154_900, 129_800,
                2020, 2022, System.currentTimeMillis() - 60_000)));
        when(blocket.elbilsannonser(anyString(), anyInt(), anyInt())).thenReturn(List.of());

        synk.synka();
        verify(blocket).elbilsannonser("MG ZS", BlocketUsedPriceClient.SALES_FORM_BEGAGNAD, 0);
    }

    @Test
    void blocketSomInteSvararStopparKorningenOchSpararIngenting() {
        List<CarSpec> lista = new ArrayList<>();
        for (int i = 0; i < 10; i++) lista.add(bil("Marke" + i + " Modell", 50, 400, 400_000));
        when(cars.getCars()).thenReturn(lista);
        when(repo.findAll()).thenReturn(List.of());
        when(blocket.elbilsannonser(anyString(), anyInt(), anyInt())).thenReturn(null);

        assertThat(synk.synka()).isZero();
        verify(blocket, times(BegagnatprisSyncService.MAX_FEL_I_FOLJD))
                .elbilsannonser(anyString(), eq(BlocketUsedPriceClient.SALES_FORM_NY), anyInt());
        verify(repo, never()).saveAll(anyList());
    }

    @Test
    void bilarMedForFaAnnonserVisasInte() {
        long nu = System.currentTimeMillis();
        when(repo.findAll()).thenReturn(List.of(
                new EvBegagnatpris("MG ZS EV", 50, 155_000, 154_900, 129_800, 2020, 2022, nu),
                new EvBegagnatpris("Denza Z9GT", 0, null, null, null, null, null, nu),
                new EvBegagnatpris("Lucid Air", 2, 900_000, 900_000, 850_000, 2023, 2024, nu)));

        assertThat(synk.visbara()).containsOnlyKeys("MG ZS EV");
    }
}
