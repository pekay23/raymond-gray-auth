const {Pool}=require('pg');
const p=new Pool({connectionString:'postgresql://neondb_owner:npg_1IJ2DMWbNkST@ep-dry-feather-bdqi9rwi-pooler.c-8.us-east-2.aws.neon.tech/raymond_gray_auth_managed?sslmode=require',connectionTimeoutMillis:30000});
async function resetMfa() {
  const email = 'floowdis@gmail.com';
  const user = await p.query('SELECT id, email, "twoFactorEnabled" FROM "user" WHERE lower(email)=$1', [email]);
  if (!user.rows.length) { console.log('User not found'); p.end(); return; }
  const userId = user.rows[0].id;
  console.log('Found user:', userId, user.rows[0].email, '2FA:', user.rows[0].twoFactorEnabled);
  await p.query('UPDATE "user" SET "twoFactorEnabled"=false WHERE id=$1', [userId]);
  console.log('Disabled 2FA');
  p.end();
}
resetMfa().catch(e => { console.error('ERR:', e.message); p.end(); });
