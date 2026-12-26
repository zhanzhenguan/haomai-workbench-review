import {useEffect,useId,useRef} from 'react';

export type EditingConfirmation={title:string;message:string;yes:string;apply:()=>Promise<void>};
export function EditingDialog({confirmation,busy,error,close,confirm}:{
  confirmation:EditingConfirmation;busy:boolean;error:string;close:()=>void;confirm:()=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null),title=useId(),description=useId();
  useEffect(()=>{
    const element=dialog.current;
    element?.showModal();
    return ()=>element?.close();
  },[]);
  return <dialog ref={dialog} className="dlg" aria-labelledby={title} aria-describedby={description}
    onCancel={event=>{event.preventDefault();if(!busy)close();}}
    onClick={event=>{if(!busy&&event.target===event.currentTarget){
      const {left,right,top,bottom}=event.currentTarget.getBoundingClientRect();
      if(event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom)close();
    }}}>
    <h3 id={title}>{confirmation.title}</h3><p id={description}>{confirmation.message}</p>
    {error&&<p className="dlg-error" role="alert">{error}</p>}
    <div className="row"><button type="button" className="btn" onClick={close} disabled={busy} autoFocus>不了</button>
      <button type="button" className="btn pri" onClick={confirm} disabled={busy}>{confirmation.yes}</button></div>
  </dialog>;
}
