package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.RoadRoute;
import se.elitrobban.elbilsladdning.model.RouteResponse;
import se.elitrobban.elbilsladdning.model.StationDto;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Tester för ruttplaneringen: antal laddstopp utifrån vägens längd och bilens
 * räckvidd, val av bästa station per stopp och att bilen når fram till var och en.
 *
 * @author Robert Andersson Kopler
 */
@ExtendWith(MockitoExtension.class)
class RouteServiceTest {

    // Stockholm och Göteborg: 398 km fågelvägen, 470 km på väg
    private static final double STHLM_LAT = 59.3293, STHLM_LON = 18.0686;
    private static final double GBG_LAT   = 57.7089, GBG_LON   = 11.9746;

    @Mock
    private OcmService ocmService;

    /** Vägen som testet kör på. Förvald: Stockholm–Göteborg. */
    private RoadRoute vag = RoadRoute.straight(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, 470);

    private RouteService service() {
        // Riktiga OperatorPriceService — ren logik utan beroenden
        return new RouteService(ocmService, new OperatorPriceService(), new RoadRouteService("") {
            @Override
            public RoadRoute route(double a, double b, double c, double d) {
                return vag;
            }
        });
    }

    private static CarSpec bil(int rangeKm) {
        return new CarSpec("Test-EV", 11, 150, List.of("type2", "ccs"), 60, rangeKm, 400_000);
    }

    private static StationDto station(String namn, double effKw) {
        return new StationDto(namn, "Adress 1", 1.0, 58.5, 15.0, effKw, effKw,
                "ccs", "Operator", null, null, 4, "123");
    }

    @Test
    void kortResaKraverIngaStopp() {
        // Sthlm C -> Arlanda (~37 km) med 400 km räckvidd
        vag = RoadRoute.straight(STHLM_LAT, STHLM_LON, 59.6498, 17.9238, 42);
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, 59.6498, 17.9238, bil(400));
        assertThat(r.stopsNeeded()).isZero();
        assertThat(r.stops()).isEmpty();
        verifyNoInteractions(ocmService); // inga stationer ska ens sökas
    }

    @Test
    void strackanArVagensLangdInteFagelvagen() {
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(1000));
        assertThat(r.totalDistanceKm()).isCloseTo(470.0, within(0.1));
    }

    @Test
    void antalStoppUtgarFran75ProcentAvRackvidden() {
        // 470 km med 300 km WLTP -> hopp = 225 km -> 3 etapper = 2 stopp (fågelvägen gav 1)
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of());
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(300));
        assertThat(r.stopsNeeded()).isEqualTo(2);
    }

    @Test
    void kortRackviddGerFlerStopp() {
        // hopp = 150 * 0,75 = 112,5 km -> ceil(470/112,5) - 1 = 4 stopp
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of());
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(150));
        assertThat(r.stopsNeeded()).isEqualTo(4);
    }

    @Test
    void valjerStationenMedHogstEffektVidVarjeStopp() {
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of(
                station("Långsam AC", 22),
                station("Ionity 350", 350),
                station("Mellansnabb", 150)));

        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400));
        assertThat(r.stops()).hasSize(1);
        assertThat(r.stops().get(0).station().name()).isEqualTo("Ionity 350");
    }

    @Test
    void stoppUtanStationerLamnasTomtMenRaknas() {
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of());
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400));
        assertThat(r.stopsNeeded()).isEqualTo(1);
        assertThat(r.stops()).isEmpty();
    }

    @Test
    void stoppetLaggsHalvvagsVidEttStopp() {
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of(station("Mitt", 150)));
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400));
        assertThat(r.stops().get(0).distanceFromStartKm())
                .isCloseTo(r.totalDistanceKm() / 2, within(1.0));
    }

    @Test
    void stoppberikasMedPrisFranOperatorstabellen() {
        StationDto ionity = new StationDto("Ionity Mariestad", "Adress 1", 1.0, 58.5, 15.0, 350, 350,
                "ccs", "Ionity GmbH", null, null, 4, "123");
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of(ionity));
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400));
        assertThat(r.stops().get(0).station().chargepricePerKwh()).isEqualTo("~6,96 kr/kWh");
    }

    @Test
    void okandOperatorLamnarPrisetTomt() {
        StationDto okand = new StationDto("BRF Laddaren", "Adress 2", 1.0, 58.5, 15.0, 150, 150,
                "ccs", "Lokal BRF", null, null, 2, "124");
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of(okand));
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400));
        assertThat(r.stops().get(0).station().chargepricePerKwh()).isNull();
    }

    @Test
    void tomtStoppVidgarRadienTillEnStationHittas() {
        // Stockholm–Göteborg 2026-10-11: stopp 1 hamnade mellan Flen och Katrineholm utan
        // laddare inom 15 km och föll bort tyst — "2 stopp" med ett enda kort.
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of());
        when(ocmService.findNearby(anyDouble(), anyDouble(), any(), eq(40))).thenReturn(List.of());
        when(ocmService.findNearby(anyDouble(), anyDouble(), any(), eq(80))).thenReturn(List.of(station("Glesbygd", 50)));
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400));
        assertThat(r.stops()).hasSize(r.stopsNeeded());
        assertThat(r.stops().get(0).station().name()).isEqualTo("Glesbygd");
    }

    @Test
    void stationInomFemtonKmVidgarInteRadien() {
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of(station("Nära", 150)));
        service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400));
        org.mockito.Mockito.verify(ocmService, org.mockito.Mockito.never())
                .findNearby(anyDouble(), anyDouble(), any(), org.mockito.ArgumentMatchers.anyInt());
    }

    // --- Felen från 2026-12-19: stoppen räknades på fågelvägen ---

    private static StationDto stationVid(RoadRoute vag, double km, double kw) {
        double[] p = vag.pointAt(km);
        return new StationDto("Vid " + Math.round(km), "Adress", 1.0, p[0], p[1], kw, kw,
                "ccs", "Operator", null, null, 4, "id" + km);
    }

    /** OCM-stubb: en station var femtonde kilometer längs vägen, inom sökradien. */
    private void stationerLangsVagen() {
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenAnswer(inv -> {
            List<StationDto> nara = new java.util.ArrayList<>();
            for (double km = 5; km < vag.totalKm(); km += 15) {
                StationDto s = stationVid(vag, km, 150);
                if (RoadRoute.haversine(inv.getArgument(0), inv.getArgument(1), s.lat(), s.lon()) <= 15) nara.add(s);
            }
            return nara;
        });
    }

    private static void ingenEtappLangreAn(double maxKm, RouteResponse r) {
        double fran = 0;
        for (var stopp : r.stops()) {
            assertThat(stopp.distanceFromStartKm() - fran).isLessThanOrEqualTo(maxKm);
            fran = stopp.distanceFromStartKm();
        }
        assertThat(r.totalDistanceKm() - fran).isLessThanOrEqualTo(maxKm);
    }

    @Test
    void ex30StockholmMalmoFarTvaStoppSomBilenNar() {
        // 513 km fågelvägen gav ett stopp 344 km bort på väg, för en bil som klarar 292
        vag = RoadRoute.straight(STHLM_LAT, STHLM_LON, 55.6050, 13.0038, 614);
        stationerLangsVagen();
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, 55.6050, 13.0038, bil(344));
        assertThat(r.stopsNeeded()).isEqualTo(2);
        assertThat(r.stops()).hasSize(2);
        ingenEtappLangreAn(344 * 0.85, r);
    }

    @Test
    void stationBortomRackviddenValjsInteFastDenArSnabbast() {
        // Tänkt stopp vid 235 km. Bilen når 0,85 * 320 = 272 km.
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of(
                stationVid(vag, 290, 350), stationVid(vag, 238, 150)));
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(320));
        assertThat(r.stops().get(0).station().name()).isEqualTo("Vid 238");
    }

    @Test
    void stationTidigtPaVagenGerEttStoppTill() {
        // 470 km med hopp 240 km är två etapper, men laddas bilen redan vid 200 km är det 270 kvar
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(
                List.of(stationVid(vag, 200, 150)), List.of(stationVid(vag, 340, 150)));
        RouteResponse r = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(320));
        assertThat(r.stops()).extracting(s -> s.station().name()).containsExactly("Vid 200", "Vid 340");
        ingenEtappLangreAn(320 * 0.85, r);
    }

    @Test
    void stoppetSokerPaVagenInteRaktOver() {
        // En väg i vinkel, som E4:an runt havet: halvvägs ligger i hörnet, inte på raka linjen
        vag = RoadRoute.of(new double[][]{{59.0, 15.0}, {61.0, 15.0}, {61.0, 18.7}}, 430);
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of());
        service().plan(59.0, 15.0, 61.0, 18.7, bil(400));
        var lat = org.mockito.ArgumentCaptor.forClass(Double.class);
        var lon = org.mockito.ArgumentCaptor.forClass(Double.class);
        org.mockito.Mockito.verify(ocmService).findNearby(lat.capture(), lon.capture(), any());
        assertThat(RoadRoute.haversine(lat.getValue(), lon.getValue(), 61.0, 15.0)).isLessThan(20);
    }

    /** Vägen ut 0–n km och samma väg hem, med en laddare var femtonde kilometer. */
    private RouteResponse turOchRetur(double km, int rangeKm) {
        vag = RoadRoute.straight(57.49, 12.08, 59.91, 10.74, km);
        RoadRoute hem = RoadRoute.straight(59.91, 10.74, 57.49, 12.08, km);
        org.mockito.Mockito.lenient().when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenAnswer(inv -> {
            List<StationDto> nara = new java.util.ArrayList<>();
            for (double k = 0; k <= km; k += 15) {
                StationDto s = stationVid(hem, k, 150);
                if (RoadRoute.haversine(inv.getArgument(0), inv.getArgument(1), s.lat(), s.lon()) <= 15) nara.add(s);
            }
            return nara;
        });
        return new RouteService(ocmService, new OperatorPriceService(), new RoadRouteService("") {
            @Override
            public RoadRoute route(double startLat, double b, double c, double d) {
                return startLat < 58 ? vag : hem;
            }
        }).planReturn(57.49, 12.08, 59.91, 10.74, bil(rangeKm));
    }

    @Test
    void kortTurOchReturKlararBadaVagarnaPaSammaLaddning() {
        RouteResponse r = turOchRetur(100, 400);
        assertThat(r.stopsNeeded()).isZero();
        assertThat(r.arrivalPct()).isEqualTo(71);              // 100 av 340 km
        assertThat(r.returnTrip().stopsNeeded()).isZero();
        assertThat(r.returnTrip().arrivalPct()).isEqualTo(41); // 200 av 340 km
    }

    @Test
    void laddningBehovsPaHemvagenFastUtresanGickUtan() {
        RouteResponse r = turOchRetur(250, 400);
        assertThat(r.stopsNeeded()).isZero();
        assertThat(r.arrivalPct()).isEqualTo(26);
        assertThat(r.returnTrip().stopsNeeded()).isEqualTo(1);
        assertThat(r.returnTrip().stops()).hasSize(1);
        assertThat(r.returnTrip().fullChargeEnough()).isTrue();
        // Första laddaren hem måste nås med det som är kvar: 340 − 250 km
        assertThat(r.returnTrip().stops().get(0).distanceFromStartKm()).isLessThanOrEqualTo(90);
    }

    @Test
    void hemresanNasAlltidMedDetSomArKvarIBatteriet() {
        for (int km = 60; km <= 900; km += 35) {
            RouteResponse r = turOchRetur(km, 400);
            double forsta = r.returnTrip().stops().isEmpty() ? km : r.returnTrip().stops().get(0).distanceFromStartKm();
            double kvarKm = r.arrivalPct() / 100.0 * 340;
            assertThat(forsta).as(km + " km").isLessThanOrEqualTo(kvarKm + 3);
            assertThat(r.returnTrip().stops()).as(km + " km").hasSize(r.returnTrip().stopsNeeded());
            assertThat(r.returnTrip().arrivalPct()).as(km + " km").isGreaterThanOrEqualTo(11);
        }
    }

    @Test
    void enkelResaHarIngenHemresa() {
        vag = RoadRoute.straight(57.49, 12.08, 59.91, 10.74, 100);
        assertThat(service().plan(57.49, 12.08, 59.91, 10.74, bil(400)).returnTrip()).isNull();
    }

    @Test
    void utlandskLaddareFarInteSvensktPris() {
        for (String land : new String[] {"NO", "DK", "SE"}) {
            StationDto s = stationVid(vag, 235, 150);
            when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of(new StationDto("Mer", s.address(),
                    1, s.lat(), s.lon(), 150, 150, "ccs", "MER", "", null, 4, "1", land)));
            String pris = service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400)).stops().get(0).station().bestPrice();
            if (land.equals("SE")) assertThat(pris).contains("kr/kWh"); else assertThat(pris).isNull();
        }
    }

    @Test
    void landskodenLasesUrAdressen() {
        assertThat(OcmService.landskod(java.util.Map.of("Country", java.util.Map.of("ISOCode", "no")))).isEqualTo("NO");
        assertThat(OcmService.landskod(java.util.Map.of())).isNull();
    }

    @Test
    void snabbladdareLangreBortGarForeLangsamLaddareVidVagen() {
        // Hem från Bergen (2026-12-30) blev stoppet 7,4 kW fast det fanns snabbladdare en bit bort
        when(ocmService.findNearby(anyDouble(), anyDouble(), any())).thenReturn(List.of(stationVid(vag, 235, 7.4)));
        when(ocmService.findNearby(anyDouble(), anyDouble(), any(), org.mockito.ArgumentMatchers.anyInt()))
                .thenReturn(List.of(stationVid(vag, 215, 150)));
        assertThat(service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400)).stops().get(0).station().maxEffKw()).isEqualTo(150);
        when(ocmService.findNearby(anyDouble(), anyDouble(), any(), org.mockito.ArgumentMatchers.anyInt())).thenReturn(List.of());
        assertThat(service().plan(STHLM_LAT, STHLM_LON, GBG_LAT, GBG_LON, bil(400)).stops().get(0).station().maxEffKw()).isEqualTo(7.4);
    }
}
