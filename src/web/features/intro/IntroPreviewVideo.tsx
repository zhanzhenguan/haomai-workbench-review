import {forwardRef,useState,type VideoHTMLAttributes} from 'react';

export const IntroPreviewVideo=forwardRef<HTMLVideoElement,VideoHTMLAttributes<HTMLVideoElement>>(
  function IntroPreviewVideo({src,...props},ref){
    const [fallback,setFallback]=useState<{source:string;url:string}>();
    const proxy=fallback?.source===src?fallback?.url:undefined;
    return <video {...props} ref={ref} src={proxy??src} onError={()=>{
      if(!src||proxy)return;
      const url=new URL(src,location.href);
      if(url.origin!==location.origin||!/^\/api\/library\/intros\/[^/]+\/preview$/.test(url.pathname)||url.searchParams.get('via')==='proxy')return;
      url.searchParams.set('via','proxy');
      setFallback({source:src,url:url.pathname+url.search+url.hash});
    }}/>;
  },
);
