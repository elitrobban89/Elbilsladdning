package se.elitrobban.elbilsladdning.service;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import se.elitrobban.elbilsladdning.model.CarSpec;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;
import se.elitrobban.elbilsladdning.repository.EvBegagnatprisRepository;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

/**
 * Begagnatpriserna till jämförelsetabellerna (2026-12-13). Proven låser det som kostar
 * Blocket-anrop: en sökning per modell och inte per version, inga anrop för färska rader, och
 * att ett Blocket som inte svarar stoppar körningen i stället för att spara tomma priser.
 *
 * @author Robert Andersson Kopler
 */
class BegagnatprisSyncServiceTest {

    private ElbilsmarknadService marknad;
    private CarSpecService cars;
    private EvBegagnatprisRepository repo;
    private BegagnatprisSyncService synk;

    private static CarSpec bil(String namn, int pris) {
        return new CarSpec(namn, 11, 135, List.of("CCS"), 77, 520, pris);
    }

    private static ElbilsmarknadService.Marknadsbild bild(String namn, int antal, Integer snitt) {
        return new ElbilsmarknadService.Marknadsbild(namn, "x", ElbilsmarknadService.Prisdel.tom(),
                new ElbilsmarknadService.Prisdel(antal, snitt, snitt, 2021, 2024, snitt), 1_000L);
    }

    @BeforeEach
    void setUp() {
        marknad = mock(ElbilsmarknadService.class);
        cars = mock(CarSpecService.class);
        repo = mock(EvBegagnatprisRepository.class);
        synk = new BegagnatprisSyncService(marknad, cars, repo);
        synk.pausMs = 0;
    }

    @Test
    @SuppressWarnings("unchecked")
    void enSokningPerModellOchSyskonenUrCachen() {
        when(cars.getCars()).thenReturn(List.of(
                bil("Volkswagen ID.4", 500_000), bil("Volkswagen ID.4 Pro 77 kWh", 520_000), bil("MG ZS EV", 300_000)));
        when(repo.findAll()).thenReturn(List.of());
        when(marknad.forBil(eq("Volkswagen ID.4"), anyBoolean())).thenReturn(Optional.of(bild("Volkswagen ID.4", 40, 330_000)));
        when(marknad.cachad(eq("Volkswagen ID.4 Pro 77 kWh"), anyBoolean())).thenReturn(Optional.of(bild("Volkswagen ID.4 Pro 77 kWh", 40, 330_000)));
        when(marknad.forBil(eq("MG ZS EV"), anyBoolean())).thenReturn(Optional.of(bild("MG ZS EV", 50, 155_000)));

        assertThat(synk.synka()).isEqualTo(3);

        verify(marknad, times(2)).forBil(anyString(), anyBoolean());
        verify(marknad, never()).forBil(eq("Volkswagen ID.4 Pro 77 kWh"), anyBoolean());
        ArgumentCaptor<List<EvBegagnatpris>> sparat = ArgumentCaptor.forClass(List.class);
        verify(repo, times(2)).saveAll(sparat.capture());
        List<EvBegagnatpris> alla = new ArrayList<>();
        sparat.getAllValues().forEach(alla::addAll);
        assertThat(alla).extracting(EvBegagnatpris::getBil)
                .containsExactly("Volkswagen ID.4", "Volkswagen ID.4 Pro 77 kWh", "MG ZS EV");
        assertThat(alla.get(2).getSnittKr()).isEqualTo(155_000);
    }

    @Test
    void farskaRaderHamtasInteIgen() {
        when(cars.getCars()).thenReturn(List.of(bil("MG ZS EV", 300_000)));
        when(repo.findAll()).thenReturn(List.of(new EvBegagnatpris("MG ZS EV", 50, 155_000, 154_900, 129_800,
                2020, 2022, System.currentTimeMillis() - 60_000)));

        assertThat(synk.synka()).isZero();
        verify(marknad, never()).forBil(anyString(), anyBoolean());
    }

    @Test
    void gamlaRaderHamtasOm() {
        when(cars.getCars()).thenReturn(List.of(bil("MG ZS EV", 300_000)));
        when(repo.findAll()).thenReturn(List.of(new EvBegagnatpris("MG ZS EV", 50, 155_000, 154_900, 129_800,
                2020, 2022, System.currentTimeMillis() - BegagnatprisSyncService.FARSK_MS - 1)));
        when(marknad.forBil(eq("MG ZS EV"), anyBoolean())).thenReturn(Optional.of(bild("MG ZS EV", 48, 150_000)));

        assertThat(synk.synka()).isEqualTo(1);
    }

    @Test
    void blocketSomInteSvararStopparKorningenOchSpararIngenting() {
        List<CarSpec> lista = new ArrayList<>();
        for (int i = 0; i < 10; i++) lista.add(bil("Marke" + i + " Modell", 400_000));
        when(cars.getCars()).thenReturn(lista);
        when(repo.findAll()).thenReturn(List.of());
        when(marknad.forBil(anyString(), anyBoolean())).thenReturn(Optional.empty());

        assertThat(synk.synka()).isZero();
        verify(marknad, times(BegagnatprisSyncService.MAX_FEL_I_FOLJD)).forBil(anyString(), anyBoolean());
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
