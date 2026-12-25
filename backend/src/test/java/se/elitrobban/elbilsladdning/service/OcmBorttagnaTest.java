package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.Test;
import se.elitrobban.elbilsladdning.model.StationDto;

import static org.assertj.core.api.Assertions.assertThat;

class OcmBorttagnaTest {

    private static StationDto st(String namn, String adress) {
        return new StationDto(namn, adress, 0.4, 57.49, 12.07, 22, 22, "Type 2 (AC)", "", "", null, 2, "1");
    }

    @Test
    void ordetNullStadasBortUrNamnOchAdress() {
        assertThat(OcmService.utanNull("Nordstans P-Hus null")).isEqualTo("Nordstans P-Hus");
        assertThat(OcmService.utanNull("Storgatan 1, null")).isEqualTo("Storgatan 1");
        assertThat(OcmService.utanNull("null")).isEmpty();
        assertThat(OcmService.utanNull("Nullarborvägen 3, Göteborg")).isEqualTo("Nullarborvägen 3, Göteborg");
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

    @Test
    void storgatanIKungsbackaArQwelloOchInteEon() {
        assertThat(OcmService.borttagen(st("Kungsbacka Storgatan - E.ON", "Storgatan 20, Kungsbacka"))).isTrue();
        var qwello = OcmService.medNyAgare(new StationDto("Kungsbacka Storgatan 20", "Storgatan 20, KUNGSBACKA", 0.4, 57.49033, 12.07966,
                11, 22, "Type 2 (AC)", "", "", null, 2, "283893"), BIL);
        assertThat(qwello.name()).isEqualTo("Kungsbacka Storgatan - Qwello");
        assertThat(qwello.operator()).isEqualTo("Qwello");
        assertThat(qwello.stationKw()).isEqualTo(22);
        assertThat(OcmService.borttagen(qwello)).isFalse();
        var massan = OcmService.medNyAgare(new StationDto("Kungsmässan", "Borgmästaregatan 5, KUNGSBACKA", 0.6, 57.49272, 12.07315,
                11, 11, "Type 2 (AC)", "", "", null, 3, "242294"), BIL);
        assertThat(massan.stationKw()).isEqualTo(22);
        assertThat(massan.maxEffKw()).isEqualTo(11);   // bilen tar 11 kW AC
        assertThat(massan.connectorCount()).isEqualTo(21);
        assertThat(massan.address()).isEqualTo("Varlagård 2, Kungsbacka");
        assertThat(massan.operator()).isEqualTo("ChargeNode");
        assertThat(OcmService.borttagen(massan)).isFalse();
        assertThat(OcmService.medNyAgare(st("Storgatan 20", "Storgatan 20, Borås"), BIL).name()).isEqualTo("Storgatan 20");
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
    void enVanligLaddareSomSaknasIOcmLaggsTillNaraOchBaraEnGang() {
        var lista = new java.util.ArrayList<StationDto>();
        OcmService.laggTillSaknadeAc(lista, 57.4877, 12.0767, BIL);
        assertThat(lista).hasSize(1);
        assertThat(lista.get(0).name()).isEqualTo("Kungsbacka Badhuset");
        assertThat(lista.get(0).operator()).isEqualTo("ChargeNode");
        assertThat(lista.get(0).stationKw()).isEqualTo(22);
        assertThat(lista.get(0).maxEffKw()).isEqualTo(11);   // bilen tar 11 kW AC
        assertThat(lista.get(0).connectorType()).doesNotContain("DC");
        OcmService.laggTillSaknadeAc(lista, 57.4877, 12.0767, BIL);
        assertThat(lista).hasSize(1);
        var iGoteborg = new java.util.ArrayList<StationDto>();
        OcmService.laggTillSaknadeAc(iGoteborg, 57.7, 11.97, BIL);
        assertThat(iGoteborg).isEmpty();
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
