package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;
import se.elitrobban.elbilsladdning.model.StationDto;

import static org.assertj.core.api.Assertions.assertThat;

class OcmBorttagnaTest {

    private static StationDto st(String namn, String adress) {
        return new StationDto(namn, adress, 0.4, 57.49, 12.07, 22, 22, "Type 2 (AC)", "", "", null, 2, "1");
    }

    @Test
    void enBorttagenLaddareVisasInte() {
        assertThat(OcmService.borttagen(st("Kungsbacka Borgmästaregatan 6", "Borgmästaregatan 6, KUNGSBACKA"))).isTrue();
        assertThat(OcmService.borttagen(st("Kungsbacka Borgmästaregatan", ""))).isTrue();
    }

    @Test
    void sammaGatnamnIEnAnnanStadStarKvar() {
        assertThat(OcmService.borttagen(st("Borgmästaregatan 2", "Borgmästaregatan 2, Göteborg"))).isFalse();
        assertThat(OcmService.borttagen(st("Kungsmässan", "Kungsbacka"))).isFalse();
    }

    private static final se.elitrobban.elbilsladdning.model.CarSpec BIL =
            new se.elitrobban.elbilsladdning.model.CarSpec("Tesla Model 3", 11, 170, java.util.List.of("type2", "ccs"), 60, 510, 550_000);

    @Test
    void enSnabbladdareSomSaknasIOcmLaggsTill() {
        var lista = new java.util.ArrayList<StationDto>();
        OcmService.laggTillSaknade(lista, 57.4877, 12.0767, 15, BIL);
        assertThat(lista).hasSize(1);
        assertThat(lista.get(0).name()).isEqualTo("Kungsbacka Supercharger");
        assertThat(lista.get(0).operator()).isEqualTo("Tesla");
        assertThat(lista.get(0).maxEffKw()).isEqualTo(170);
        assertThat(lista.get(0).stationKw()).isEqualTo(250);
        assertThat(lista.get(0).distanceKm()).isBetween(0.5, 1.5);
    }

    @Test
    void denLaggsInteTillLangtBortaUtanCcsEllerTvaGanger() {
        var lista = new java.util.ArrayList<StationDto>();
        OcmService.laggTillSaknade(lista, 59.33, 18.06, 15, BIL);                 // Stockholm
        assertThat(lista).isEmpty();
        var bilUtanCcs = new se.elitrobban.elbilsladdning.model.CarSpec("Nissan Leaf", 7, 50, java.util.List.of("type2", "chademo"), 40, 270, 300_000);
        OcmService.laggTillSaknade(lista, 57.4877, 12.0767, 15, bilUtanCcs);
        assertThat(lista).isEmpty();
        lista.add(new StationDto("Tesla Supercharger Kungsbacka", "", 0.9, 57.4802, 12.0809, 170, 250, "CCS Combo 2 (DC)", "Tesla", "", null, 20, "9"));
        OcmService.laggTillSaknade(lista, 57.4877, 12.0767, 15, BIL);
        assertThat(lista).hasSize(1);
    }
}
