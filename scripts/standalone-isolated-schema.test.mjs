import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {isolatedSchemaDdl,isolatedRoleGrants,schema,workerRole,runnerRole} from './standalone-isolated-schema.mjs';
const require=createRequire(new URL('../identity/beta-evaluation/package.json',import.meta.url));
const {PGlite}=await import(pathToFileURL(require.resolve('@electric-sql/pglite')).href);
test('isolated migration and restricted grants leave unrelated schema untouched',{timeout:120000},async()=>{
  const db=await PGlite.create();
  try {
    await db.exec(`create role ${workerRole} login; create role ${runnerRole} login valid until 'infinity'; create schema unrelated; create table unrelated.private_data(id text); revoke all on schema unrelated from public;`);
    await db.exec('begin;');
    const ddl=(await isolatedSchemaDdl()).replaceAll('(current_database()=\'postgres\' and current_user=\'postgres\' and current_schema()=\'public\')',
      `(current_database()='postgres' and current_user='postgres' and current_schema()='${schema}')`);
    await db.exec(ddl);
    await db.exec(isolatedRoleGrants());
    await db.exec('commit;');
    await db.exec(`set search_path=${schema}; set role ${runnerRole}`);
    const scope=(await db.query('select current_schema() as schema, has_any_column_privilege(current_user,\'"managedIdentityAdmin"\',\'INSERT,UPDATE\') as managed_write, has_schema_privilege(current_user,current_schema(),\'CREATE\') as can_create')).rows[0];
    assert.equal(scope.schema,schema);assert.equal(scope.can_create,false);assert.equal(scope.managed_write,false);
    await assert.rejects(db.query('select * from unrelated.private_data'));
    await assert.rejects(db.query('insert into "managedIdentityAdmin" ("userId","createdBy") values (\'a\',\'b\')'));
    await db.exec(`reset role; set role ${workerRole}`);
    await db.query('select count(*) from "user"');
    await assert.rejects(db.query('select * from unrelated.private_data'));
    await assert.rejects(db.query('delete from "managedIdentityAdmin"'));
    await db.exec('reset role');
    const versions=(await db.query('select version from "managedIdentitySchemaMigration" order by version')).rows.map(x=>x.version);
    assert.deepEqual(versions,[2,3,4,5,6,7]);
    // Exercise the same explicit privilege removal used by the owner tool.
    for(const role of [workerRole,runnerRole]) {
      await db.exec(`alter role ${role} nologin; revoke all on all tables in schema ${schema} from ${role};`);
      if(role===runnerRole) {
        const revokes=isolatedRoleGrants().split('\n')
          .filter(line=>line.startsWith('grant ')&&line.endsWith(` to "${role}";`))
          .map(line=>line.replace(/^grant /,'revoke ').replace(` to "${role}";`,` from "${role}";`));
        for(const sql of revokes)await db.exec(sql);
      }
      await db.exec(`revoke all on schema ${schema} from ${role}; drop role ${role};`);
    }
  } finally {await db.close();}
});
