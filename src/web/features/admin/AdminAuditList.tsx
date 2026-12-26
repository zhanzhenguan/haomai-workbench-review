import {api} from '../../utils/api';
import {PageHistoryRow} from '../motion/PageMotion';

export type AuditLog={id:string;createdAt:number;actorName:string;action:string;targetId:string|null};
export const readAdminAudit=()=>api<{logs:AuditLog[]}>('/admin/audit');

const actionNames:Record<string,string>={
  create_user: "建号",
  edit_user: "编辑人员",
  reset_password: "重置密码",
  revoke_token: "作废好麦登录",
  import_users: "批量导入",
  rename_group: "改组名",
  set_group_library: "改共享素材库",
  change_own_password: "修改自己的密码",
  bootstrap_admin: "创建首个管理员",
};

export function AdminAuditList({logs}:{logs:AuditLog[]}){
  return logs.length ? (
    logs.map((log) => (
      <PageHistoryRow key={log.id}>
        <div>
          <span>
            {new Date(log.createdAt).toLocaleString("zh-CN", {
              timeZone: "Asia/Shanghai",
            })}{" "}
            · {log.actorName}
          </span>
          <b>
            {actionNames[log.action] || log.action}
          </b>
        </div>
        <p className="note">{log.targetId || "整批操作"}</p>
      </PageHistoryRow>
    ))
  ) : (
    <p className="note">还没有操作记录</p>
  );
}
