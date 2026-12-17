import { useCallback, useEffect, useRef, useState } from "react";
import { hapticImpact } from "../../lib/native/haptics";

export function useDoubleTapLike(hasLike: boolean, like: () => Promise<boolean>) {
  const [optimisticLike, setOptimisticLike] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    if (hasLike) setOptimisticLike(false);
  }, [hasLike]);
  const latest = useRef({ hasLike, optimisticLike, like });
  latest.current = { hasLike, optimisticLike, like };
  const likeOnce = useCallback(() => {
    const current = latest.current;
    if (current.hasLike || current.optimisticLike || inFlight.current) return;
    inFlight.current = true;
    setOptimisticLike(true);
    hapticImpact();
    void current
      .like()
      .catch(() => false)
      .then((success) => {
        if (!success) setOptimisticLike(false);
      })
      .finally(() => {
        inFlight.current = false;
      });
  }, []);
  return { optimisticLike, likeOnce };
}
