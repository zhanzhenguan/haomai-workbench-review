const triggers=['video_publish_restores','publish_items'].flatMap(table=>['INSERT','UPDATE','DELETE'].map(operation=>{
  const rows=operation==='INSERT'?['NEW']:operation==='DELETE'?['OLD']:['OLD','NEW'];
  return `CREATE TRIGGER dashboard_input_${table}_${operation.toLowerCase()} AFTER ${operation} ON ${table} BEGIN
    ${rows.map(row=>`INSERT INTO workspace_scope_revisions(scope,id,revision)
      SELECT 'person',user_id,1 FROM videos WHERE id=${row}.video_id
      ON CONFLICT(scope,id) DO UPDATE SET revision=revision+1;`).join('\n')}
    END;`;
}));
export const dashboardInputsMigration={
  version:55,name:'dashboard_input_revisions',
  sql:`CREATE INDEX videos_dashboard_owner ON videos(user_id,merged_into_video_id);\n`+triggers.join('\n'),
};
