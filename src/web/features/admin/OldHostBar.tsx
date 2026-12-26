import {useSyncExternalStore} from 'react';
import '../../styles/admin/build-refresh.css';
import {buildRefreshView,subscribeBuildRefresh} from '../../utils/build-refresh';
import {hostVersionFromAgent,oldHostMessage} from '../../../shared/core/old-host';

/** 网页本身需要刷新时，先显示网页新版提示条。 */
export function OldHostBar({theme}:{theme:string}){
  const refresh=useSyncExternalStore(subscribeBuildRefresh,buildRefreshView);
  const message=oldHostMessage(hostVersionFromAgent(navigator.userAgent));
  if(refresh.phase!=='idle'||!message)return null;
  return <div className={'hb build-refresh build-refresh-old'+(theme==='dark'?' theme-dark':'')} role="status" aria-label="好麦版本太旧">
    <span>{message}</span>
  </div>;
}
