// The database owner grants and audits this exact banned synthetic account.
// This helper only checks it. The runner never grants administrator access.
export async function requireUiPregrant(db){
  const result=await db.query(`select 1 from "managedIdentityAdmin" a
    join "user" u on u.id=a."userId"
    where a."userId"=$1 and a."createdBy"=$2
      and a."createdAt" between now()-interval '10 minutes' and now()
      and u.email=$3 and u.banned=true and u."banReason"='Synthetic employee pilot retired'
      and u."twoFactorEnabled"=false
      and not exists(select 1 from "session" where "userId"=$1)
      and not exists(select 1 from "twoFactor" where "userId"=$1)
      and not exists(select 1 from "managedRealmMembership" where "userId"=$1 and status='active')
      and exists(select 1 from "managedIdentityAudit" e where e."actorId"=$2
        and e."targetId"=$1 and e."targetType"='user' and e.action='employee_pilot.synthetic_admin_granted'
        and e.outcome='success' and e."createdAt" between a."createdAt" and now())
    for update of u`,['rg-employee-pilot-admin-20261231','rg-employee-pilot-bootstrap',
    'employee-pilot-admin-20261231@example.test']);
  if(result.rowCount!==1) throw Error('audited owner pregrant required');
}

// Read-only check used before the owner is asked to grant anything.
export async function requireUiPregrantAbsent(db){
  const result=await db.query(`select 1 from "user" u where u.id=$1 and u.email=$2
    and u.banned=true and u."banReason"='Synthetic employee pilot retired' and u."twoFactorEnabled"=false
    and exists(select 1 from account where "userId"=$1 and "providerId"='credential')
    and not exists(select 1 from account where "userId"=$1 and "providerId"<>'credential')
    and not exists(select 1 from "managedIdentityAdmin" where "userId"=$1)
    and not exists(select 1 from "session" where "userId"=$1)
    and not exists(select 1 from "twoFactor" where "userId"=$1)
    and not exists(select 1 from "managedRealmMembership" where "userId"=$1 and status='active')`,
  ['rg-employee-pilot-admin-20261231','employee-pilot-admin-20261231@example.test']);
  if(result.rowCount!==1) throw Error('retired synthetic administrator required');
}
