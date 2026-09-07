#!/bin/sh
set -eu
umask 027

read_secret() {
  secret_path="$1"
  if [ ! -f "${secret_path}" ] || [ ! -r "${secret_path}" ]; then
    printf '%s\n' 'required Mergin secret is unavailable' >&2
    exit 1
  fi
  secret_value="$(cat -- "${secret_path}")"
  if [ -z "${secret_value}" ]; then
    printf '%s\n' 'required Mergin secret is empty' >&2
    exit 1
  fi
  printf '%s' "${secret_value}"
}

DB_PASSWORD="$(read_secret /run/secrets/mergin-database-password)"
SECRET_KEY="$(read_secret /run/secrets/mergin-flask-secret)"
SECURITY_BEARER_SALT="$(read_secret /run/secrets/mergin-bearer-salt)"
SECURITY_EMAIL_SALT="$(read_secret /run/secrets/mergin-email-salt)"
SECURITY_PASSWORD_SALT="$(read_secret /run/secrets/mergin-password-salt)"
redis_password="$(read_secret /run/secrets/mergin-redis-password)"
BROKER_URL="redis://default:${redis_password}@mergin-redis:6379/0"
CELERY_RESULT_BACKEND="${BROKER_URL}"
export DB_PASSWORD SECRET_KEY SECURITY_BEARER_SALT SECURITY_EMAIL_SALT \
  SECURITY_PASSWORD_SALT BROKER_URL CELERY_RESULT_BACKEND
unset redis_password secret_value

case "${1:-}" in
  data-init)
    mkdir -p /data/geodiff /data/tmp /data/projects_archives /data/diagnostic_logs \
      /data/project-templates
    if [ ! -e /data/project-templates/rockdev-field-v1 ]; then
      cp -R /opt/rockdev/rockdev-field-v1 /data/project-templates/rockdev-field-v1
    fi
    if [ ! -e /data/project-templates/rockdev-field-v2 ]; then
      cp -R /opt/rockdev/rockdev-field-v2 /data/project-templates/rockdev-field-v2
    fi
    chown 901:999 /data
    chown -R 901:999 /data/geodiff /data/tmp /data/projects_archives \
      /data/diagnostic_logs /data/project-templates
    chmod 0750 /data /data/geodiff /data/tmp /data/projects_archives \
      /data/diagnostic_logs /data/project-templates
    ;;
  init-db)
    exec /app/entrypoint.sh 'flask init-db'
    ;;
  bootstrap-operator)
    exec /app/entrypoint.sh '/opt/rockdev/mergin-bootstrap-operator.py'
    ;;
  server)
    exec /app/entrypoint.sh 'gunicorn --config config.py application:application'
    ;;
  server-check)
    exec /app/entrypoint.sh 'flask server check'
    ;;
  celery-worker)
    export GEVENT_WORKER=0 NO_MONKEY_PATCH=1
    exec /app/entrypoint.sh 'celery -A application.celery worker --loglevel=info --concurrency=1'
    ;;
  celery-beat)
    export GEVENT_WORKER=0 NO_MONKEY_PATCH=1
    exec /app/entrypoint.sh 'celery -A application.celery beat --loglevel=info --schedule /data/celerybeat-schedule'
    ;;
  *)
    printf '%s\n' 'unsupported Mergin backend role' >&2
    exit 64
    ;;
esac
