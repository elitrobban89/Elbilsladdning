package se.elitrobban.elbilsladdning.repository;

import org.springframework.data.jpa.repository.JpaRepository;
import se.elitrobban.elbilsladdning.model.EvBegagnatpris;

/** @author Robert Andersson Kopler */
public interface EvBegagnatprisRepository extends JpaRepository<EvBegagnatpris, String> {
}
