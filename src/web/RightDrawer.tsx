import * as Dialog from '@radix-ui/react-dialog';
import type {ReactNode,RefObject} from 'react';

export function RightDrawer({container,overlayClass,contentClass,trigger,initialFocus,open,onClose,children}:{
  container:HTMLElement;overlayClass:string;contentClass:string;trigger:HTMLElement;
  initialFocus:RefObject<HTMLElement>;open:boolean;onClose:()=>void;children:ReactNode;
}){
  return <Dialog.Root open={open} onOpenChange={value=>{if(!value)onClose();}}>
    <Dialog.Portal container={container}>
      <Dialog.Overlay className={overlayClass}/>
      <Dialog.Content className={contentClass} aria-modal="true" onOpenAutoFocus={event=>{
        event.preventDefault();initialFocus.current?.focus({preventScroll:true});
      }} onCloseAutoFocus={event=>{
        event.preventDefault();trigger.focus({preventScroll:true});
      }}>{children}</Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
