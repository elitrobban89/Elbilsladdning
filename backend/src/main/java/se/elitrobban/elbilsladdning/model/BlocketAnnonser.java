package se.elitrobban.elbilsladdning.model;

import jakarta.persistence.*;

/**
 * Annonserna från Blocket för ett sökord ("Volvo EX30"), som JSON med bara fälten prisräkningen läser.
 *
 * <p>Tjänsten somnar på gratisplanen och tömmer då minnescachen. Härifrån kommer priserna tillbaka
 * utan nya anrop, och de är reserv när Blocket inte svarar.
 *
 * @author Robert Andersson Kopler
 */
@Entity
@Table(name = "blocket_annonser")
public class BlocketAnnonser {

    @Id
    @Column(length = 120)
    private String sokord;

    @Column(columnDefinition = "text", nullable = false)
    private String json;

    @Column(name = "hamtad_ms", nullable = false)
    private long hamtadMs;

    public BlocketAnnonser() {}

    public BlocketAnnonser(String sokord, String json, long hamtadMs) {
        this.sokord = sokord;
        this.json = json;
        this.hamtadMs = hamtadMs;
    }

    public String getSokord() { return sokord; }
    public String getJson()   { return json; }
    public long getHamtadMs() { return hamtadMs; }
}
