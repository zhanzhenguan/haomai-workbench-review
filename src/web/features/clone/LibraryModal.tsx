import {cloneElement,type ReactElement} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {motion,useReducedMotion} from 'framer-motion';

// Kept independent of the app theme bootstrap so component renders need no host.
export function PrototypeModal({title,onClose,children,overlayClass}:{title:string;onClose:()=>void;children:ReactElement;overlayClass:string}){
 const reduced=useReducedMotion();
 return <Dialog.Root open onOpenChange={open=>{if(!open)onClose();}}><Dialog.Overlay asChild><motion.div className={overlayClass} onClick={onClose} initial={reduced?false:{opacity:0}} animate={{opacity:1}} transition={{duration:reduced?0:.25}}><Dialog.Content asChild aria-describedby={undefined}>{cloneElement(children,{},<><Dialog.Title className="company-sr-only">{title}</Dialog.Title>{children.props.children}</>)}</Dialog.Content></motion.div></Dialog.Overlay></Dialog.Root>;
}
