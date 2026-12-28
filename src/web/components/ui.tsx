import React, { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { motion, useReducedMotion } from "framer-motion";
export function PrototypeModal({
  title,
  onClose,
  children,
  overlayClass = "mask",
}: {
  title: string;
  onClose: () => void;
  children: React.ReactElement;
  overlayClass?: string;
}) {
  const reduced = useReducedMotion();
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Overlay asChild>
        <motion.div
          className={overlayClass}
          onClick={onClose}
          initial={reduced ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        >
          <Dialog.Content asChild aria-describedby={undefined}>
            {React.cloneElement(
              children,
              {},
              <>
                <Dialog.Title className="sr-only">{title}</Dialog.Title>
                {children.props.children}
              </>,
            )}
          </Dialog.Content>
        </motion.div>
      </Dialog.Overlay>
    </Dialog.Root>
  );
}
export function Sheet({
  title,
  sub,
  onClose,
  children,
  footer,
  className = "sm",
}: {
  title: string;
  sub?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <PrototypeModal title={title} onClose={onClose}>
      <div
        className={"sheet " + className}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sh-hd">
          <div>
            <h2>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          <button
            className="x"
            type="button"
            aria-label="关闭"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="sh-bd">{children}</div>
        {footer && <div className="sh-ft">{footer}</div>}
      </div>
    </PrototypeModal>
  );
}
export function useClock() {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    let timer:ReturnType<typeof setInterval>|undefined;
    const sync=()=>{
      clearInterval(timer);
      if(document.hidden)return;
      setDate(new Date());
      timer=setInterval(()=>setDate(new Date()),1000);
    };
    sync();
    document.addEventListener('visibilitychange',sync);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync);};
  }, []);
  return date;
}
export {useTheme} from "../hooks/appearance";
