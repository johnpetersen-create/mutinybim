import Std

set_option autoImplicit false

namespace MutinyGeometry

structure Point where
  x : Rat
  y : Rat

def cross (a b : Point) : Rat := a.x * b.y - b.x * a.y

def edgeSum (start : Point) : List Point → Rat
  | [] => 0
  | next :: rest => cross start next + edgeSum next rest

def endPoint (start : Point) : List Point → Point
  | [] => start
  | next :: rest => endPoint next rest

theorem edgeSum_append (start : Point) (xs ys : List Point) :
    edgeSum start (xs ++ ys) = edgeSum start xs + edgeSum (endPoint start xs) ys := by
  induction xs generalizing start with
  | nil => simp [edgeSum, endPoint, Rat.zero_add]
  | cons next rest ih => simp [edgeSum, endPoint, ih, Rat.add_assoc]

theorem endPoint_append_single (start last : Point) (xs : List Point) :
    endPoint start (xs ++ [last]) = last := by
  induction xs generalizing start with
  | nil => rfl
  | cons next rest ih => exact ih next

/-- Twice signed shoelace area. Include the last-to-first edge. -/
def signedDoubleArea : List Point → Rat
  | [] => 0
  | first :: rest => edgeSum first (rest ++ [first])

def advance : List Point → List Point
  | [] => []
  | first :: rest => rest ++ [first]

theorem signedDoubleArea_advance (ring : List Point) :
    signedDoubleArea (advance ring) = signedDoubleArea ring := by
  cases ring with
  | nil => rfl
  | cons first nexts =>
    cases nexts with
    | nil => rfl
    | cons next rest =>
      change edgeSum next ((rest ++ [first]) ++ [next]) =
        cross first next + edgeSum next (rest ++ [first])
      rw [edgeSum_append, endPoint_append_single]
      simp only [edgeSum, Rat.add_zero]
      exact Rat.add_comm _ _

def advanceN : Nat → List Point → List Point
  | 0, ring => ring
  | n + 1, ring => advance (advanceN n ring)

/-- Any number of moves of the starting vertex preserves the exact signed area sum. -/
theorem signedDoubleArea_advanceN (steps : Nat) (ring : List Point) :
    signedDoubleArea (advanceN steps ring) = signedDoubleArea ring := by
  induction steps with
  | zero => rfl
  | succ steps ih => calc
      signedDoubleArea (advanceN (steps + 1) ring)
        = signedDoubleArea (advance (advanceN steps ring)) := rfl
      _ = signedDoubleArea (advanceN steps ring) := signedDoubleArea_advance _
      _ = signedDoubleArea ring := ih

#print axioms signedDoubleArea_advanceN

end MutinyGeometry
