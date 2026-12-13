package se.elitrobban.elbilsladdning.controller;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;
import se.elitrobban.elbilsladdning.service.BegagnatprisSyncService;
import se.elitrobban.elbilsladdning.service.CarSpecService;
import se.elitrobban.elbilsladdning.service.ElbilsmarknadService;

import java.util.Map;

import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/**
 * Begagnatpriserna för jämförelsetabellerna når fram via HTTP (2026-12-13).
 *
 * @author Robert Andersson Kopler
 */
@WebMvcTest(ElbilsmarknadController.class)
class ElbilsmarknadControllerTest {

    @Autowired private MockMvc mvc;
    @MockitoBean private ElbilsmarknadService marknad;
    @MockitoBean private CarSpecService carSpecService;
    @MockitoBean private BegagnatprisSyncService begagnatpris;

    @Test
    void begagnatprisernaForAllaBilarSvararPaSinAdress() throws Exception {
        when(begagnatpris.visbara()).thenReturn(Map.of("MG ZS EV",
                new EvBegagnatpris("MG ZS EV", 50, 155_000, 154_900, 129_800, 2020, 2022, 1_797_000_000_000L, "version", 2)));

        mvc.perform(get("/api/car-market/begagnat"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "max-age=3600"))
                .andExpect(jsonPath("$.hamtad").value(1_797_000_000_000L))
                .andExpect(jsonPath("$.bilar['MG ZS EV'].snittKr").value(155_000))
                .andExpect(jsonPath("$.bilar['MG ZS EV'].antal").value(50))
                .andExpect(jsonPath("$.bilar['MG ZS EV'].arsFran").value(2020))
                .andExpect(jsonPath("$.bilar['MG ZS EV'].niva").value("version"));
    }
}
