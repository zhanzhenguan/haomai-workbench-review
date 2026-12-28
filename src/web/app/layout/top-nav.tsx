// The bar above the page and the company frame around it, for roles that see the company navigation.
import type {ReactNode} from 'react';
import type {CurrentUser} from '../../../shared/schema';
import {CompanyShell} from '../../features/company/CompanyShell';
import {OldHostBar} from '../../features/admin/OldHostBar';
import {mobilePublishPath} from '../router';

/** 旧版桌面端提示条；只在已登录时出现。 */
export function TopBar({theme}:{theme:string}){
  return <OldHostBar theme={theme}/>;
}

/** 非组员页面的公司外壳（侧边导航、账号菜单）；手机发布页自己占满整屏。 */
export function PageFrame({user,theme,path,onLogout,children}:{
  user:CurrentUser|null;theme:string;path:string;onLogout:()=>void;children:ReactNode;
}){
  return user&&user.role!=='member'&&path!==mobilePublishPath
    ? <CompanyShell key={JSON.stringify([user.id,user.role,user.groupId,user.groupName])} user={user} theme={theme} path={path} onLogout={onLogout}>{children}</CompanyShell>
    : <>{children}</>;
}