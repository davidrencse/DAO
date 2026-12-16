/-!
# Interval algebra behind facility hours and room availability

This file is the verified model of the interval helpers in `dao/temporal.py`
that every scheduling and booking decision depends on:

* `merge`     — `temporal.merge`: sort by start, then fold, coalescing
                overlapping *and touching* intervals.
* `subtract`  — `temporal.subtract`: remove closures from opening hours.
* `clip`      — the day-bounds clipping in `temporal.hours_for_day` that
                carries overnight hours from the previous day.
* `containedIn` — the decision `any(a <= s and e <= b for a, b in merge(xs))`
                used by `temporal.is_open` and `LibCal.availability`.

Instants are integers (UTC microseconds in the service); intervals are
half-open `[lo, hi)`, matching how the service treats a closing time as the
first instant that is *not* open.

## Main results

* `covers_merge`        — merging preserves exactly the covered instants.
* `separated_merge`     — merged output is strictly separated and well formed.
* `containedIn_iff`     — the containment check is sound **and** complete:
                          it answers `true` iff every instant of the query is
                          covered by the input, i.e. touching opening blocks
                          (13:00–14:00, 14:00–15:00) correctly allow a booking
                          that spans them, and a one-instant gap rejects it.
* `covers_subtract`     — an instant is open after closures iff it was open
                          and is not closed.
* `covers_clipAll`      — clipping to a day keeps exactly the day's instants.

Every proof depends only on Lean's standard axioms; `check.sh` audits this.
-/

namespace Dao

/-- A half-open interval `[lo, hi)` of instants. -/
structure Iv where
  lo : Int
  hi : Int
  deriving Repr, DecidableEq

/-- `x` lies in the half-open interval `i`. -/
def Iv.Mem (i : Iv) (x : Int) : Prop := i.lo ≤ x ∧ x < i.hi

/-- An interval whose start does not exceed its end. -/
def Iv.WF (i : Iv) : Prop := i.lo ≤ i.hi

/-- The instant `x` is covered by some interval of `L`. -/
def Covers (L : List Iv) (x : Int) : Prop := ∃ i ∈ L, i.Mem x

/-- Intervals listed in non-decreasing order of start. -/
def SortedByStart (L : List Iv) : Prop := L.Pairwise (fun a b => a.lo ≤ b.lo)

/-- Well-formed intervals separated by gaps: each ends strictly before the
next one starts, so no two of them overlap or touch. -/
def Separated (L : List Iv) : Prop :=
  (∀ i ∈ L, i.WF) ∧ L.Pairwise (fun a b => a.hi < b.lo)

@[simp] theorem covers_nil (x : Int) : ¬ Covers [] x := by
  simp [Covers]

@[simp] theorem covers_cons (i : Iv) (L : List Iv) (x : Int) :
    Covers (i :: L) x ↔ i.Mem x ∨ Covers L x := by
  simp [Covers]

theorem covers_append (L M : List Iv) (x : Int) :
    Covers (L ++ M) x ↔ Covers L x ∨ Covers M x := by
  simp only [Covers, List.mem_append]
  constructor
  · rintro ⟨i, h | h, hx⟩
    · exact Or.inl ⟨i, h, hx⟩
    · exact Or.inr ⟨i, h, hx⟩
  · rintro (⟨i, h, hx⟩ | ⟨i, h, hx⟩)
    · exact ⟨i, Or.inl h, hx⟩
    · exact ⟨i, Or.inr h, hx⟩

theorem covers_perm {L M : List Iv} (h : L.Perm M) (x : Int) :
    Covers L x ↔ Covers M x := by
  simp only [Covers, h.mem_iff]

/-! ## Merging -/

/-- The fold body of `temporal.merge`, written recursively: `cur` is the
interval being grown (`result[-1]` in Python). -/
def mergeFrom (cur : Iv) : List Iv → List Iv
  | [] => [cur]
  | y :: ys =>
    if y.lo ≤ cur.hi then mergeFrom ⟨cur.lo, max cur.hi y.hi⟩ ys
    else cur :: mergeFrom y ys

/-- `temporal.merge` on input that is already sorted by start. -/
def mergeSorted : List Iv → List Iv
  | [] => []
  | x :: xs => mergeFrom x xs

/-- Stable sort by start instant. -/
def sortByStart (L : List Iv) : List Iv :=
  L.mergeSort (fun a b => decide (a.lo ≤ b.lo))

/-- `temporal.merge`. Python sorts `(start, end)` tuples; ties on `start`
are coalesced into one interval regardless of their order, so sorting by
start alone yields the same result. -/
def merge (L : List Iv) : List Iv := mergeSorted (sortByStart L)

theorem sortedByStart_sortByStart (L : List Iv) : SortedByStart (sortByStart L) := by
  have h := List.pairwise_mergeSort (le := fun a b : Iv => decide (a.lo ≤ b.lo))
    (by intro a b c hab hbc; simp only [decide_eq_true_eq] at *; omega)
    (by intro a b; simp only [Bool.or_eq_true, decide_eq_true_eq]; omega)
    L
  unfold SortedByStart sortByStart
  exact h.imp (by intro a b hab; simpa using hab)

theorem covers_sortByStart (L : List Iv) (x : Int) :
    Covers (sortByStart L) x ↔ Covers L x :=
  covers_perm (List.mergeSort_perm _ _) x

theorem covers_mergeFrom :
    ∀ (ys : List Iv) (cur : Iv), SortedByStart (cur :: ys) →
      ∀ x, Covers (mergeFrom cur ys) x ↔ cur.Mem x ∨ Covers ys x
  | [], cur, _, x => by simp [mergeFrom]
  | y :: ys, cur, hs, x => by
    have hs' : (∀ z ∈ y :: ys, cur.lo ≤ z.lo) ∧ SortedByStart (y :: ys) :=
      List.pairwise_cons.mp hs
    have hcy : cur.lo ≤ y.lo := hs'.1 y (by simp)
    have hrest : (∀ z ∈ ys, y.lo ≤ z.lo) ∧ SortedByStart ys := List.pairwise_cons.mp hs'.2
    unfold mergeFrom
    split
    · rename_i hle
      have hsorted : SortedByStart (⟨cur.lo, max cur.hi y.hi⟩ :: ys) :=
        List.pairwise_cons.mpr ⟨fun z hz => hs'.1 z (by simp [hz]), hrest.2⟩
      rw [covers_mergeFrom ys _ hsorted x]
      simp only [covers_cons, Iv.Mem]
      -- `omega` reasons about the arithmetic; split on the opaque tail.
      by_cases hc : Covers ys x <;> simp only [hc, or_true, or_false] <;> omega
    · rw [covers_cons, covers_mergeFrom ys y hs'.2 x, covers_cons]

theorem covers_mergeSorted (L : List Iv) (h : SortedByStart L) (x : Int) :
    Covers (mergeSorted L) x ↔ Covers L x := by
  cases L with
  | nil => simp [mergeSorted]
  | cons i L => simp only [mergeSorted]; rw [covers_mergeFrom L i h x, covers_cons]

/-- **Merging preserves coverage**: an instant is covered by `merge L` iff
it is covered by `L`. Holds for arbitrary input, well formed or not. -/
theorem covers_merge (L : List Iv) (x : Int) : Covers (merge L) x ↔ Covers L x := by
  unfold merge
  rw [covers_mergeSorted _ (sortedByStart_sortByStart L), covers_sortByStart]

theorem lo_le_mergeFrom :
    ∀ (ys : List Iv) (cur : Iv), SortedByStart (cur :: ys) →
      ∀ j ∈ mergeFrom cur ys, cur.lo ≤ j.lo
  | [], cur, _, j, hj => by simp [mergeFrom] at hj; subst hj; omega
  | y :: ys, cur, hs, j, hj => by
    have hs' := List.pairwise_cons.mp hs
    have hcy : cur.lo ≤ y.lo := hs'.1 y (by simp)
    have hrest := List.pairwise_cons.mp hs'.2
    unfold mergeFrom at hj
    split at hj
    · have hsorted : SortedByStart (⟨cur.lo, max cur.hi y.hi⟩ :: ys) :=
        List.pairwise_cons.mpr ⟨fun z hz => hs'.1 z (by simp [hz]), hrest.2⟩
      exact lo_le_mergeFrom ys _ hsorted j hj
    · simp only [List.mem_cons] at hj
      rcases hj with rfl | hj
      · omega
      · have := lo_le_mergeFrom ys y hs'.2 j hj; omega

theorem separated_mergeFrom :
    ∀ (ys : List Iv) (cur : Iv), SortedByStart (cur :: ys) → (∀ i ∈ cur :: ys, i.WF) →
      Separated (mergeFrom cur ys)
  | [], cur, _, hw => by
    refine ⟨?_, by simp [mergeFrom]⟩
    intro i hi; simp [mergeFrom] at hi; subst hi; exact hw _ (by simp)
  | y :: ys, cur, hs, hw => by
    have hs' := List.pairwise_cons.mp hs
    have hrest := List.pairwise_cons.mp hs'.2
    have hwc : cur.WF := hw cur (by simp)
    unfold mergeFrom
    split
    · have hsorted : SortedByStart (⟨cur.lo, max cur.hi y.hi⟩ :: ys) :=
        List.pairwise_cons.mpr ⟨fun z hz => hs'.1 z (by simp [hz]), hrest.2⟩
      apply separated_mergeFrom ys _ hsorted
      intro i hi
      simp only [List.mem_cons] at hi
      rcases hi with rfl | hi
      · simp only [Iv.WF] at hwc ⊢; omega
      · exact hw i (by simp [hi])
    · rename_i hgt
      have ih := separated_mergeFrom ys y hs'.2 (fun i hi => hw i (by simp [hi]))
      refine ⟨?_, List.pairwise_cons.mpr ⟨?_, ih.2⟩⟩
      · intro i hi
        simp only [List.mem_cons] at hi
        rcases hi with rfl | hi
        · exact hwc
        · exact ih.1 i hi
      · intro j hj
        have := lo_le_mergeFrom ys y hs'.2 j hj
        omega

/-- **Merged output is canonical**: well formed, and strictly separated, so
no two merged intervals overlap or even touch. -/
theorem separated_merge (L : List Iv) (hw : ∀ i ∈ L, i.WF) : Separated (merge L) := by
  unfold merge
  have hs := sortedByStart_sortByStart L
  have hw' : ∀ i ∈ sortByStart L, i.WF := fun i hi =>
    hw i ((List.mergeSort_perm _ _).mem_iff.mp hi)
  generalize sortByStart L = M at hs hw'
  cases M with
  | nil => exact ⟨by simp [mergeSorted], by simp [mergeSorted]⟩
  | cons i M => exact separated_mergeFrom M i hs hw'

/-! ## The containment decision -/

/-- On separated intervals, a non-empty query `[s, e)` is covered pointwise
iff a *single* interval contains it. -/
theorem separated_contained_iff :
    ∀ (L : List Iv), Separated L → ∀ s e : Int, s < e →
      ((∀ x, s ≤ x → x < e → Covers L x) ↔ ∃ i ∈ L, i.lo ≤ s ∧ e ≤ i.hi)
  | [], _, s, e, hse => by
    constructor
    · intro h; exact absurd (h s (Int.le_refl s) hse) (covers_nil s)
    · rintro ⟨i, hi, _⟩; simp at hi
  | i :: rest, hsep, s, e, hse => by
    have hp := List.pairwise_cons.mp hsep.2
    have hgap : ∀ j ∈ rest, i.hi < j.lo := hp.1
    have hsep' : Separated rest := ⟨fun j hj => hsep.1 j (by simp [hj]), hp.2⟩
    have hwi : i.WF := hsep.1 i (by simp)
    -- Every instant covered by `rest` lies strictly after `i`.
    have after : ∀ x, Covers rest x → i.hi < x := by
      rintro x ⟨j, hj, hjx⟩
      have := hgap j hj; simp only [Iv.Mem] at hjx; omega
    constructor
    · intro hcov
      by_cases hs : i.lo ≤ s ∧ s < i.hi
      · -- The query starts inside `i`, so it must end inside `i` as well:
        -- otherwise the instant `i.hi` would be uncovered.
        refine ⟨i, by simp, hs.1, ?_⟩
        apply Int.not_lt.mp
        intro hlt
        rcases (covers_cons _ _ _).mp (hcov i.hi (Int.le_of_lt hs.2) hlt) with h | h
        · simp only [Iv.Mem] at h; omega
        · have := after _ h; omega
      · -- The query starts beyond `i`, so `rest` covers all of it.
        have hstart : i.hi < s := by
          rcases (covers_cons _ _ _).mp (hcov s (Int.le_refl s) hse) with h | h
          · exact absurd h hs
          · exact after _ h
        have hrest : ∀ x, s ≤ x → x < e → Covers rest x := by
          intro x hsx hxe
          rcases (covers_cons _ _ _).mp (hcov x hsx hxe) with h | h
          · simp only [Iv.Mem] at h; omega
          · exact h
        obtain ⟨j, hj, hjs⟩ := (separated_contained_iff rest hsep' s e hse).mp hrest
        exact ⟨j, by simp [hj], hjs⟩
    · rintro ⟨j, hj, hjs, hje⟩ x hsx hxe
      exact ⟨j, hj, by omega, by omega⟩

/-- The executable check `any(a <= s and e <= b for a, b in merge(L))`. -/
def containedIn (L : List Iv) (s e : Int) : Bool :=
  (merge L).any (fun i => decide (i.lo ≤ s ∧ e ≤ i.hi))

/-- **The containment check is correct.** For any well-formed opening
intervals and any non-empty query `[s, e)`, `containedIn` returns `true`
exactly when every instant of the query is open. This is the guarantee
behind `temporal.is_open` and the room-availability check. -/
theorem containedIn_iff (L : List Iv) (hw : ∀ i ∈ L, i.WF) (s e : Int) (hse : s < e) :
    containedIn L s e = true ↔ ∀ x, s ≤ x → x < e → Covers L x := by
  have key := separated_contained_iff (merge L) (separated_merge L hw) s e hse
  simp only [containedIn, List.any_eq_true, decide_eq_true_eq]
  constructor
  · intro h x hsx hxe
    exact (covers_merge L x).mp (key.mpr h x hsx hxe)
  · intro h
    exact key.mp (fun x hsx hxe => (covers_merge L x).mpr (h x hsx hxe))

/-! ## Closures -/

/-- Remove one closure `c` from one interval `i` (the inner loop body of
`temporal.subtract`). -/
def cut (c i : Iv) : List Iv :=
  if i.hi ≤ c.lo ∨ c.hi ≤ i.lo then [i]
  else (if i.lo < c.lo then [⟨i.lo, c.lo⟩] else []) ++
       (if c.hi < i.hi then [⟨c.hi, i.hi⟩] else [])

/-- `temporal.subtract`: closures are merged, then removed one at a time. -/
def subtract (L C : List Iv) : List Iv :=
  (merge C).foldl (fun acc c => acc.flatMap (cut c)) L

theorem covers_cut (c i : Iv) (x : Int) : Covers (cut c i) x ↔ i.Mem x ∧ ¬ c.Mem x := by
  unfold cut
  simp only [Iv.Mem]
  split
  · simp only [covers_cons, covers_nil, or_false, Iv.Mem]; omega
  · rw [covers_append]
    split <;> split <;>
      simp only [covers_cons, covers_nil, or_false, false_or, false_iff, Iv.Mem] <;> omega

theorem covers_flatMap_cut (c : Iv) (L : List Iv) (x : Int) :
    Covers (L.flatMap (cut c)) x ↔ Covers L x ∧ ¬ c.Mem x := by
  induction L with
  | nil => simp
  | cons i L ih =>
    rw [List.flatMap_cons, covers_append, covers_cut, ih, covers_cons]
    constructor
    · rintro (⟨h1, h2⟩ | ⟨h1, h2⟩)
      · exact ⟨Or.inl h1, h2⟩
      · exact ⟨Or.inr h1, h2⟩
    · rintro ⟨h1 | h1, h2⟩
      · exact Or.inl ⟨h1, h2⟩
      · exact Or.inr ⟨h1, h2⟩

theorem covers_foldl_cut :
    ∀ (cs L : List Iv) (x : Int),
      Covers (cs.foldl (fun acc c => acc.flatMap (cut c)) L) x ↔ Covers L x ∧ ¬ Covers cs x
  | [], L, x => by simp
  | c :: cs, L, x => by
    rw [List.foldl_cons, covers_foldl_cut cs _ x, covers_flatMap_cut, covers_cons]
    constructor
    · rintro ⟨⟨h1, h2⟩, h3⟩
      exact ⟨h1, fun h => h.elim h2 h3⟩
    · rintro ⟨h1, h2⟩
      exact ⟨⟨h1, fun h => h2 (Or.inl h)⟩, fun h => h2 (Or.inr h)⟩

/-- **Closures are applied exactly**: after subtracting closures, an instant
is open iff it was open and no closure covers it. -/
theorem covers_subtract (L C : List Iv) (x : Int) :
    Covers (subtract L C) x ↔ Covers L x ∧ ¬ Covers C x := by
  unfold subtract
  rw [covers_foldl_cut, covers_merge]

/-! ## Day clipping (overnight hours) -/

/-- Clip interval `i` to the day `d`, as `hours_for_day` does for both the
previous day's and the current day's published intervals. Intervals that
miss the day are dropped. -/
def clip (d i : Iv) : List Iv :=
  if i.lo < d.hi ∧ d.lo < i.hi then [⟨max i.lo d.lo, min i.hi d.hi⟩] else []

def clipAll (d : Iv) (L : List Iv) : List Iv := L.flatMap (clip d)

theorem covers_clip (d i : Iv) (x : Int) : Covers (clip d i) x ↔ i.Mem x ∧ d.Mem x := by
  unfold clip
  split <;> simp only [covers_cons, covers_nil, or_false, false_iff, Iv.Mem] <;> omega

/-- **Clipping is exact**: after clipping, an instant is covered iff it was
covered and lies within the day. Overnight hours published on the previous
day therefore open exactly the early-morning instants of the current day. -/
theorem covers_clipAll (d : Iv) (L : List Iv) (x : Int) :
    Covers (clipAll d L) x ↔ Covers L x ∧ d.Mem x := by
  induction L with
  | nil => simp [clipAll]
  | cons i L ih =>
    unfold clipAll at *
    rw [List.flatMap_cons, covers_append, covers_clip, ih, covers_cons]
    constructor
    · rintro (⟨h1, h2⟩ | ⟨h1, h2⟩)
      · exact ⟨Or.inl h1, h2⟩
      · exact ⟨Or.inr h1, h2⟩
    · rintro ⟨h1 | h1, h2⟩
      · exact Or.inl ⟨h1, h2⟩
      · exact Or.inr ⟨h1, h2⟩

/-- Clipped intervals stay inside the day. -/
theorem clipAll_within (d : Iv) (L : List Iv) : ∀ j ∈ clipAll d L, d.lo ≤ j.lo ∧ j.hi ≤ d.hi := by
  intro j hj
  simp only [clipAll, List.mem_flatMap] at hj
  obtain ⟨i, _, hj⟩ := hj
  unfold clip at hj
  split at hj
  · simp only [List.mem_singleton] at hj; subst hj; constructor <;> dsimp only <;> omega
  · simp at hj

end Dao
