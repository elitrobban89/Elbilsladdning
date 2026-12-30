package se.elitrobban.elbilsladdning.model;

/** @author Robert Andersson Kopler */
public record StationDto(
        String name,
        String address,
        double distanceKm,
        double lat,
        double lon,
        double maxEffKw,
        double stationKw,
        String connectorType,
        String operator,
        String usageCost,
        String chargepricePerKwh,
        int connectorCount,         // 0 = unknown; populated from NOBIL when available
        String ocmId,               // OCM station ID — used for Chargeprice open_charge_map adapter
        String country              // landskod, t.ex. "NO"; null = okänt
) {
    public StationDto(String name, String address, double distanceKm, double lat, double lon, double maxEffKw,
                      double stationKw, String connectorType, String operator, String usageCost,
                      String chargepricePerKwh, int connectorCount, String ocmId) {
        this(name, address, distanceKm, lat, lon, maxEffKw, stationKw, connectorType, operator, usageCost,
                chargepricePerKwh, connectorCount, ocmId, null);
    }

    /** Operatörstabellen har svenska priser, så den får bara användas på laddare i Sverige. */
    public boolean abroad() {
        return country != null && !country.equalsIgnoreCase("SE");
    }

    public StationDto withUsageCost(String cost) {
        return new StationDto(name, address, distanceKm, lat, lon, maxEffKw, stationKw, connectorType, operator, cost,
                chargepricePerKwh, connectorCount, ocmId, country);
    }

    public String bestPrice() {
        if (chargepricePerKwh != null && !chargepricePerKwh.isBlank()) return chargepricePerKwh;
        if (usageCost         != null && !usageCost.isBlank())         return usageCost;
        return null;
    }
}
