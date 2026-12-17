import { useEffect, useRef, useState } from "react";
import { hapticImpact } from "../../lib/native/haptics";

export function useDoubleTapLike(hasLike: boolean, like: () => Promise<boolean>) {
  const [optimisticLike, setOptimisticLike] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    if (hasLike) setOptimisticLike(false);
  }, [hasLike]);
  return {
    optimisticLike,
    likeOnce() {
      if (hasLike || optimisticLike || inFlight.current) return;
      inFlight.current = true;
      setOptimisticLike(true);
      hapticImpact();
      void like()
        .catch(() => false)
        .then((success) => {
          if (!success) setOptimisticLike(false);
        })
        .finally(() => {
          inFlight.current = false;
        });
    },
  };
}
