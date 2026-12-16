import DaoVerify.Intervals

/-! Prints the axioms each headline theorem depends on. `check.sh` fails if
anything other than Lean's three standard axioms (or `sorryAx`) appears. -/

#print axioms Dao.covers_merge
#print axioms Dao.separated_merge
#print axioms Dao.containedIn_iff
#print axioms Dao.covers_subtract
#print axioms Dao.covers_clipAll
#print axioms Dao.clipAll_within
