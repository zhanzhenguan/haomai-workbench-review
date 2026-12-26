import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {useCompanyHeadSlots} from '../motion/company-header-context';
import '../../styles/company/company-page-head.css';

type Props={
  title:string;
  section:string;
  description?:ReactNode;
  metric?:ReactNode;
  children?:ReactNode;
};

export function CompanyPageHead({title,section,description,metric,children}:Props){
  const slots=useCompanyHeadSlots();
  const actions=<>
    {metric!=null&&metric!==false&&<div className="company-page-metric">{metric}</div>}
    {children&&<div className="company-page-actions">{children}</div>}
  </>;
  if(slots)return <>
    {slots.description&&description&&createPortal(description,slots.description)}
    {slots.actions&&createPortal(actions,slots.actions)}
  </>;
  return <header className="company-page-head">
    <div className="company-page-intro">
      <div className="company-page-heading"><h1>{title}</h1><span>好麦内部后台 · {section}</span></div>
      {description&&<div className="company-page-description">{description}</div>}
    </div>
    {actions}
  </header>;
}
