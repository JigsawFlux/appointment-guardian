#!/usr/bin/env bash
# Seed 75 synthetic FHIR R4 Patients + Appointments into a local HAPI FHIR server.
# Idempotent: skips resources that already exist (checked by identifier).
# Requires: curl, bash 4+
#
# Usage:
#   HAPI_FHIR_BASE_URL=http://10.x.x.x:8080/fhir ./scripts/seed-fhir.sh

set -uo pipefail

BASE_URL="${HAPI_FHIR_BASE_URL:-http://localhost:8080/fhir}"
SEED_SYSTEM="https://appointment-guardian/seed"
TOTAL=75

FIRST_NAMES=(
  James Sarah Mohammed Priya David Emma Ali Fatima
  John Aisha Robert Nadia William Amara Thomas Yasmin
  Michael Sophie Daniel Rania Oliver Charlotte Harry Zara
  George Grace Jack Lucy Noah Hannah Charlie Olivia
  Jacob Amelia Ethan Ava Liam Mia Logan Isabella
  Karim Leila Tariq Hana Ibrahim Samira Hassan Layla
  Pawel Anna Andrzej Katarzyna Piotr Magdalena Radu Elena
  Bogdan Ioana Mircea Alina Vikram Meera Arjun Kavya
  Raj Deepa Suresh Ananya Ahmed Mariam Omar Laila
  Chen Wei Min Jing
)

LAST_NAMES=(
  Smith Jones Williams Brown Taylor Davies Wilson Evans
  Khan Ahmed Ali Rahman Begum Islam Patel Shah
  Kowalski Nowak Wisniewski Ionescu Popescu Constantin
  Singh Kumar Sharma Gupta Chatterjee Mukherjee
  Hussein Hassan Mahmoud Abdi Li Wang Zhang
)

LANGUAGES=(en bn ur pl ro)
SPECIALTIES=(Cardiology Orthopaedics Dermatology Ophthalmology Neurology)
LOCATIONS=(
  "Main Outpatients, Block A"
  "North Wing Clinic"
  "Day Surgery Unit"
  "Outpatient Dept 3"
  "Specialist Centre"
)
MINUTES=(00 15 30 45)

pick() {
  local -n _arr=$1
  local idx=$(( $2 % ${#_arr[@]} ))
  echo "${_arr[$idx]}"
}

days_from_now() {
  local days=$1
  local slot_idx=$2
  local hour minute
  printf -v hour "%02d" $(( 9 + (slot_idx % 7) ))
  minute=$(pick MINUTES "$slot_idx")
  if [[ "$OSTYPE" == "darwin"* ]]; then
    date -u -v "+${days}d" "+%Y-%m-%dT${hour}:${minute}:00.000Z"
  else
    date -u -d "+${days} days" "+%Y-%m-%dT${hour}:${minute}:00.000Z"
  fi
}

test_phone() {
  printf "+1500555%04d" $(( $1 + 1 ))
}

fhir_get() {
  curl -sf -H "Accept: application/fhir+json" "${BASE_URL}${1}" 2>/dev/null || echo '{}'
}

fhir_post() {
  local body=$2
  local http_code response
  response=$(curl -s -w "\n%{http_code}" -X POST \
    -H "Content-Type: application/fhir+json" \
    -H "Accept: application/fhir+json" \
    --data-raw "$body" \
    "${BASE_URL}${1}")
  http_code=$(echo "$response" | tail -1)
  body_out=$(echo "$response" | head -n -1)
  if [[ "$http_code" -lt 200 || "$http_code" -ge 300 ]]; then
    echo "FHIR POST ${1} failed HTTP ${http_code}: ${body_out}" >&2
    return 1
  fi
  echo "$body_out"
}

extract_id() {
  # Handles both `"id":"val"` and `"id": "val"` (HAPI FHIR pretty-prints)
  echo "$1" | grep -o '"id": *"[^"]*"' | head -1 | sed 's/"id": *"\([^"]*\)"/\1/'
}

resource_exists() {
  local resource_type=$1
  local seed_id=$2
  local result
  result=$(fhir_get "/${resource_type}?identifier=${SEED_SYSTEM}|${seed_id}")
  local total
  total=$(echo "$result" | grep -o '"total": *[0-9]*' | head -1 | grep -o '[0-9]*$')
  if [[ "${total:-0}" -gt 0 ]]; then
    # Extract ID from first entry resource
    echo "$result" | grep -o '"id": *"[^"]*"' | head -1 | sed 's/"id": *"\([^"]*\)"/\1/'
    return 0
  fi
  return 1
}

# ── Verify FHIR reachable ──────────────────────────────────────────────────────
echo "Seeding ${TOTAL} patients + appointments into ${BASE_URL}"
if ! curl -sf "${BASE_URL}/metadata" -o /dev/null; then
  echo "ERROR: Cannot reach FHIR server at ${BASE_URL}"
  exit 1
fi
echo "FHIR server reachable"

created=0
skipped=0

for (( i=0; i<TOTAL; i++ )); do
  seed_id=$(printf "seed-%03d" $(( i + 1 )))
  patient_seed_id="${seed_id}-patient"
  appointment_seed_id="${seed_id}-appointment"

  first_name=$(pick FIRST_NAMES $(( i * 7 + 3 )))
  last_name=$(pick LAST_NAMES $(( i * 3 + 1 )))
  language=$(pick LANGUAGES "$i")
  specialty=$(pick SPECIALTIES "$i")
  location=$(pick LOCATIONS "$i")
  phone=$(test_phone "$i")
  days_ahead=$(( 7 + (i % 8) ))
  appt_start=$(days_from_now "$days_ahead" "$i")
  # End = start + 30 min (crude: just change the minute digits isn't safe, so we use a fixed end pattern)
  appt_end=$(days_from_now "$days_ahead" $(( i + 2 )))  # ~30 min later slot

  # ── Patient ────────────────────────────────────────────────────────────────
  patient_id=""
  if patient_id=$(resource_exists Patient "$patient_seed_id") 2>/dev/null; then
    printf "[%d/%d] Patient %s exists (%s), " $(( i + 1 )) "$TOTAL" "$patient_seed_id" "$patient_id"
  else
    patient_json=$(cat <<JSON
{
  "resourceType": "Patient",
  "identifier": [{"system": "${SEED_SYSTEM}", "value": "${patient_seed_id}"}],
  "name": [{"family": "${last_name}", "given": ["${first_name}"], "use": "official"}],
  "telecom": [{"system": "phone", "value": "${phone}", "use": "mobile"}],
  "communication": [{"language": {"coding": [{"system": "urn:ietf:bcp:47", "code": "${language}"}]}, "preferred": true}],
  "active": true
}
JSON
)
    result=$(fhir_post "/Patient" "$patient_json")
    patient_id=$(extract_id "$result")
    if [[ -z "$patient_id" ]]; then
      echo "ERROR: could not extract patient ID from response, skipping"
      continue
    fi
    printf "[%d/%d] Created patient %s (%s), " $(( i + 1 )) "$TOTAL" "$patient_seed_id" "$patient_id"
  fi

  # ── Appointment ────────────────────────────────────────────────────────────
  if resource_exists Appointment "$appointment_seed_id" &>/dev/null; then
    echo "appointment ${appointment_seed_id} exists — skipped"
    (( skipped++ )) || true
    continue
  fi

  appt_json=$(cat <<JSON
{
  "resourceType": "Appointment",
  "identifier": [{"system": "${SEED_SYSTEM}", "value": "${appointment_seed_id}"}],
  "status": "booked",
  "serviceType": [{"coding": [{"system": "http://snomed.info/sct", "display": "${specialty}"}]}],
  "specialty": [{"coding": [{"system": "http://snomed.info/sct", "display": "${specialty}"}]}],
  "appointmentType": {"coding": [{"system": "http://terminology.hl7.org/CodeSystem/v2-0276", "code": "FOLLOWUP", "display": "Followup appointment"}]},
  "description": "Outpatient ${specialty} appointment",
  "start": "${appt_start}",
  "end": "${appt_end}",
  "comment": "${location}",
  "participant": [{"actor": {"reference": "Patient/${patient_id}", "display": "${first_name} ${last_name}"}, "status": "accepted"}]
}
JSON
)
  result=$(fhir_post "/Appointment" "$appt_json")
  appt_id=$(extract_id "$result")
  echo "appointment ${appointment_seed_id} created (${appt_id})"
  (( created++ )) || true
done

echo ""
echo "Done. Created: ${created}  Skipped: ${skipped}  Total: ${TOTAL}"
