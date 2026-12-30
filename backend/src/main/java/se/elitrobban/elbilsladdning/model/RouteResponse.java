package se.elitrobban.elbilsladdning.model;

import java.util.List;

/**
 * @param arrivalPct batteri kvar vid destinationen, räknat på verklig räckvidd och fullt batteri vid start
 * @param returnTrip hemresan, eller null för en enkel resa
 * @author Robert Andersson Kopler
 */
public record RouteResponse(double totalDistanceKm, int stopsNeeded, String carName, List<RouteStop> stops,
                            Integer arrivalPct, ReturnTrip returnTrip) {

    public RouteResponse(double totalDistanceKm, int stopsNeeded, String carName, List<RouteStop> stops) {
        this(totalDistanceKm, stopsNeeded, carName, stops, null, null);
    }
}
