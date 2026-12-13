package se.elitrobban.elbilsladdning.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Vad en bil ur billistan kostar begagnad på Blocket: genomsnittet av annonserna (högst
 * 15 000 mil, rena elbilar), en rad per bil.
 *
 * <p><b>Varför en tabell och inte bara cachen i {@code ElbilsmarknadService}.</b> Jämförelse-
 * tabellerna i appen behöver priset för ALLA bilar på en gång, och det är ett par hundra
 * Blocket-sökningar. De görs en gång i veckan av {@code BegagnatprisSyncService} och sparas här,
 * så att en omstart på Renders gratisnivå inte tömmer dem.
 *
 * <p>En bil utan annonser sparas också (antal 0): då vet synken att den är kontrollerad och
 * frågar inte Blocket om den igen förrän veckan gått.
 *
 * @author Robert Andersson Kopler
 */
@Entity
@Table(name = "ev_begagnatpris")
public class EvBegagnatpris {

    /** Bilens namn exakt som i billistan. */
    @Id
    @Column(length = 200)
    private String bil;

    private int antal;
    private Integer snittKr;
    private Integer medianKr;
    private Integer billigastKr;
    private Integer arsFran;
    private Integer arsTill;
    /** När Blocket tillfrågades, i millisekunder sedan epoken. */
    private long hamtadMs;
    /**
     * "version" när priset bygger på annonser för just den versionen (batteri, räckvidd eller
     * versionsnamn stämmer), "modell" när versionen hade för få och modellens snitt står i stället.
     */
    @Column(length = 10)
    private String niva;
    /** Vilken räknemetod raden gjordes med; en äldre metod räknas som inaktuell och hämtas om. */
    private Integer metod;

    public EvBegagnatpris() {}

    public EvBegagnatpris(String bil, int antal, Integer snittKr, Integer medianKr, Integer billigastKr,
                          Integer arsFran, Integer arsTill, long hamtadMs, String niva, int metod) {
        this(bil, antal, snittKr, medianKr, billigastKr, arsFran, arsTill, hamtadMs);
        this.niva = niva;
        this.metod = metod;
    }

    public EvBegagnatpris(String bil, int antal, Integer snittKr, Integer medianKr, Integer billigastKr,
                          Integer arsFran, Integer arsTill, long hamtadMs) {
        this.bil = bil;
        this.antal = antal;
        this.snittKr = snittKr;
        this.medianKr = medianKr;
        this.billigastKr = billigastKr;
        this.arsFran = arsFran;
        this.arsTill = arsTill;
        this.hamtadMs = hamtadMs;
    }

    public String getBil() { return bil; }
    public int getAntal() { return antal; }
    public Integer getSnittKr() { return snittKr; }
    public Integer getMedianKr() { return medianKr; }
    public Integer getBilligastKr() { return billigastKr; }
    public Integer getArsFran() { return arsFran; }
    public Integer getArsTill() { return arsTill; }
    public long getHamtadMs() { return hamtadMs; }
    public String getNiva() { return niva; }
    public int getMetod() { return metod == null ? 0 : metod; }
}
