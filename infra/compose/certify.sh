#!/bin/sh
# Runs as root:65532 without capabilities. Only the intended consumers mount each volume.
# Postgres permits a root-owned 0640 key readable by its supplementary group.
set -eu
umask 027
if [ ! -f /server/complete ]; then
  cd /tmp
  umask 077
  printf '[req]\ndistinguished_name=dn\n[dn]\n' > /tmp/openssl.cnf
  export OPENSSL_CONF=/tmp/openssl.cnf
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -subj '/CN=INVICTUS local CA' -addext basicConstraints=critical,CA:TRUE \
    -days 365 -keyout ca.key -out ca.pem
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -subj /CN=postgres -keyout /server/server.key -out server.csr
  printf 'subjectAltName=DNS:postgres\nbasicConstraints=critical,CA:FALSE\n' > leaf.cnf
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial \
    -extfile leaf.cnf -days 365 -out /server/server.pem
  chmod 0640 /server/server.key /server/server.pem
  umask 027
  cp ca.pem /server/ca.pem
  chmod 0640 /server/ca.pem
  touch /server/complete
fi
openssl x509 -in /server/server.pem -checkend 0 -noout
for role in admin api queue history dispatch console indexer telegram; do
  if [ ! -s "/$role/password" ]; then
    openssl rand -hex 32 > "/$role/new"
    mv "/$role/new" "/$role/password"
  fi
  cp /server/ca.pem "/$role/ca.pem"
done
for role in api telegram; do
  if [ ! -s "/$role/second" ]; then
    openssl rand -hex 32 > "/$role/new"
    mv "/$role/new" "/$role/second"
  fi
done
