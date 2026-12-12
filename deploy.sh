#!/bin/bash
# Déploiement avec downtime minimal (~3-5s au lieu du rebuild complet)
# Usage: ./deploy.sh

set -e
cd "$(dirname "$0")"

echo "[1/2] Build de la nouvelle image (ancien container toujours actif)..."
docker-compose build lequizz

echo "[2/2] Bascule vers la nouvelle image..."
docker-compose up -d --no-deps --force-recreate lequizz

echo "Déployé."
