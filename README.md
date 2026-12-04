# Masroof

Masroof is a corporate expense management capstone developed by Inventors (Group 5) for Samsung Innovation Campus. Employees submit expenses and receipts, managers review department requests, and finance teams monitor approved spending, manage budgets and category limits, and view four-week forecasts.

The app uses React, FastAPI, and MySQL. EasyOCR suggests receipt details, Isolation Forest flags unusual requests for review, and Linear Regression forecasts weekly departmental spending.

## Quick start on Windows

Install Docker Desktop, Python 3.12, Node.js 22.12 or later, and npm. Start Docker Desktop, then follow the API and anomaly service steps below. Run each service in a separate PowerShell window and keep it running. For a full demo, place the seed files before starting the API.

## Get the API running

Open PowerShell in the repository root and run:

```powershell
cd .\api
docker compose up -d --wait
docker compose ps
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt -r ..\ml\requirements.txt
```

Reuse the virtual environment if you already have one. The following URL matches the development settings in [api/docker-compose.yaml](api/docker-compose.yaml). If port 3306 is occupied, publish MySQL on an available port and use that port in the URL. In the same terminal, start FastAPI:

```powershell
$env:DATABASE_URL = 'mysql+pymysql://masroof:my_secure_password@127.0.0.1:3306/masroof?charset=utf8mb4'
$env:AI_SERVICE_URL = 'http://127.0.0.1:8001'
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

Keep the terminal open and check that [the backend is running](http://localhost:8000/health). You can explore the expense endpoints in [Swagger](http://localhost:8000/docs).

If `/health` returns 500 and the API log shows `TypeError: get_logger()` from FastAPI's OpenTelemetry code, stop the API, run `.\.venv\Scripts\python.exe -m pip install fastapi==0.115.12` from `api/`, then restart it.

## Start scoring in a second terminal

From the repository root, open another PowerShell window and run:

```powershell
cd .\ml
..\api\.venv\Scripts\python.exe -m uvicorn src.service:app --port 8001
```

Check [the model version](http://localhost:8001/health) before sending a request.

## Start the frontend

From the repository root in a third PowerShell window:

```powershell
cd .\frontend
npm ci
$env:VITE_API_URL = '/api'
npm run dev
```

Open the URL Vite prints, usually [http://127.0.0.1:5173](http://127.0.0.1:5173). Vite forwards requests under `/api` to FastAPI on port 8000. See the [frontend README](frontend/README.md) for build and test commands.

## Demo data and accounts

Extract the team's demo CSVs directly into `api/seed_data/`: `categories.csv`, `departments.csv`, `users.csv`, `expense_limits.csv`, `budget.csv`, and `expenses.csv`. The API loads them on startup. The CSVs are distributed separately. Without them, the API seeds the six expense categories.

Use `users.csv` to select an employee, a manager from the same department, and a finance user. The default password for seeded accounts is `Masroof123!` for local demos.

## Receipt scanning

For receipt scanning, install `ml/requirements-ocr.txt` in the API environment and follow the [OCR setup guide](api/README.ocr.md). It also explains the merchant-name migration for existing databases.

## Walk through one request

Use a test employee and manager from the same department.

1. Sign in as the employee and submit a request using an existing category. The request starts as `pending`. Upload a JPG, PNG, or PDF receipt up to 5 MB. The upload endpoint is `POST /expenses/{id}/attachment` with multipart field `file`.
2. Open the request again via `GET /expenses/{id}`. The first response can have empty AI fields because scoring runs in the background after saving. Once it finishes, the response includes `risk_level`, `anomaly_score`, and `ai_analysis`. The manager's review page uses `ai_analysis` to display the risk level and any reasons.
3. Edit the pending request and open it again after scoring finishes. A change to the amount, category, or date also refreshes the financial warnings.
4. Switch to the manager and approve the request with its receipt, or reject it with a note. The employee can reopen it to check the final status. Only an approved request contributes to actual department spending.

If the request saves but the AI fields stay empty, check the anomaly service health and the backend terminal for scoring errors.
