"""Create a unique local-only Keycloak/PostgreSQL env file without printing secrets."""
from secrets import token_hex
from pathlib import Path

target=Path(__file__).resolve().parents[1]/'.env'
if target.exists():
    raise SystemExit('Local .env already exists; leaving it untouched.')
values={
    'KC_BOOTSTRAP_ADMIN_USERNAME':'local-admin',
    'KC_BOOTSTRAP_ADMIN_PASSWORD':token_hex(32),
    'POSTGRES_DB':'raymond_gray_auth_dev',
    'POSTGRES_USER':'raymond_gray_auth_dev',
    'POSTGRES_PASSWORD':token_hex(32),
}
with target.open('x',encoding='utf-8',newline='\n') as output:
    output.write('# Generated local development secrets. Never copy to hosted environments.\n')
    output.writelines(f'{key}={value}\n' for key,value in values.items())
print('Created ignored local .env with unique synthetic development credentials.')
