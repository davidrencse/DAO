import DaoVerify.Intervals

/-!
# Differential-testing oracle

Reads one query per line on stdin and answers with the *verified*
definitions from `DaoVerify.Intervals`. Used by
`tests/test_interval_refinement.py` to check that `dao/temporal.py`
computes the same results on randomly generated inputs.

Protocol (whitespace-separated integers):

    M a1 b1 a2 b2 ...            -> merged intervals "lo hi lo hi ..."
    S n a1 b1 ... an bn c1 d1 ... -> subtract closures (c, d) from the first n
    C s e a1 b1 ...              -> "true" or "false" for containedIn
-/

open Dao

def pairs : List Int → List Iv
  | a :: b :: rest => ⟨a, b⟩ :: pairs rest
  | _ => []

def render (L : List Iv) : String :=
  " ".intercalate (L.flatMap fun i => [toString i.lo, toString i.hi])

def answer (line : String) : Option String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | "M" :: rest => some (render (merge (pairs (rest.filterMap String.toInt?))))
  | "S" :: n :: rest => do
    let k ← n.toNat?
    let nums := rest.filterMap String.toInt?
    some (render (subtract (pairs (nums.take (2 * k))) (pairs (nums.drop (2 * k)))))
  | "C" :: rest =>
    match rest.filterMap String.toInt? with
    | s :: e :: nums => some (toString (containedIn (pairs nums) s e))
    | _ => none
  | _ => none

partial def loop (stdin : IO.FS.Stream) (stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then return
  stdout.putStrLn ((answer (line.map fun c => if c.isWhitespace then ' ' else c)).getD "error")
  stdout.flush
  loop stdin stdout

def main : IO Unit := do
  loop (← IO.getStdin) (← IO.getStdout)
