import {createContext,useContext,useLayoutEffect,useRef,type MutableRefObject,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import type {Dashboard} from '../../../shared/core/dashboard';
import type {CompanySnapshots} from '../../utils/company-snapshots';

type HeadSlots={description:HTMLElement|null;actions:HTMLElement|null};
type HeaderContext={account:MutableRefObject<(()=>void)|null>;summary:HTMLElement|null;pageHead?:HeadSlots;snapshots:CompanySnapshots;openAlerts:()=>void};
export const CompanyHeaderContext=createContext<HeaderContext|null>(null);
export const useCompanyHeadSlots=()=>useContext(CompanyHeaderContext)?.pageHead;

export const useCompanySnapshots=()=>useContext(CompanyHeaderContext)?.snapshots;

export function useCompanyDashboardSnapshot(data:Dashboard|undefined){
  const snapshots=useCompanySnapshots();
  useLayoutEffect(()=>{if(data)snapshots?.dashboard(data);},[snapshots,data]);
}

export function useCompanyHeader(openAccount?:()=>void){
  const account=useContext(CompanyHeaderContext)?.account;
  const action=useRef(openAccount);
  action.current=openAccount;
  const hasAction=!!openAccount;
  useLayoutEffect(()=>{
    if(!account||!hasAction)return;
    const open=()=>action.current?.();
    account.current=open;
    return()=>{if(account.current===open)account.current=null;};
  },[account,hasAction]);
  return !!account;
}

export function CompanyHeaderSummary({children}:{children:ReactNode}){
  const target=useContext(CompanyHeaderContext)?.summary;
  return target?createPortal(children,target):null;
}
