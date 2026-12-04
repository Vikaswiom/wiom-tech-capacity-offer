-- Technician Capacity Offer — per-CSP progress for the CSP page (PRD R4/R5, C-02/C-03/C-08/C-09).
-- {{CSPS}} = VALUES ('<csp_id>', '<window start, ISO +05:30>'), ...  (window start = opt-in time, C-08)
-- All dates IST. Counted install task = offered to the CSP after window start, slot day before 1 Jan 2027.
WITH csps (csp_id, win_start) AS (SELECT column1, TO_TIMESTAMP_TZ(column2) FROM {{CSPS}}),
iec AS (
  SELECT i.CSP_ID csp_id, i.EXECUTION_CANDIDATE_ID ec, i.EXECUTOR_ID, i.CREATED_AT, i.ACCEPTED_AT,
         i.INSTALLATION_COMPLETED_AT, i.CURRENT_STATE, i.TASK_STATUS,
         COALESCE(i.CONFIRMED_SLOT_DATE, i.PROPOSED_SLOT_DATE, i.SLOT_DATE, TO_DATE(DATEADD(minute, 330, i.CREATED_AT))) slot_day
  FROM PROD_DB.CSP_TAS_SERVICE_CSP_TAS_SERVICE.INSTALL_EXECUTION_CANDIDATES i
  WHERE i._FIVETRAN_ACTIVE AND i.CSP_ID IN (SELECT csp_id FROM csps)),
counted AS (
  SELECT c.csp_id,
    COUNT(*) offered,
    COUNT_IF(i.INSTALLATION_COMPLETED_AT IS NOT NULL) completed,
    COUNT_IF(i.INSTALLATION_COMPLETED_AT IS NULL AND i.TASK_STATUS = 'OPEN') open,
    COUNT_IF(i.CURRENT_STATE = 'DECLINED') declined,
    COUNT_IF(i.CURRENT_STATE = 'CANCELLED_BY_UPSTREAM' AND i.ACCEPTED_AT IS NULL) timed_out,
    COUNT_IF(i.CURRENT_STATE = 'CANCELLED_BY_CUSTOMER') cust_cancelled
  FROM csps c JOIN iec i ON i.csp_id = c.csp_id
  WHERE i.CREATED_AT >= c.win_start AND i.slot_day < '2027-01-01'
  GROUP BY 1),
ex AS (SELECT EXECUTOR_USER_ID uid, CSP_ID csp_id, ROLE, USER_STATUS, FIRST_NAME FROM PROD_DB.DBT_CSP.DIM_EXECUTOR WHERE ETL_CURRENT),
tasks AS (  -- install + service tasks given to a person, with the day given
  SELECT csp_id, EXECUTOR_ID uid, CREATED_AT FROM iec WHERE EXECUTOR_ID IS NOT NULL
  UNION ALL
  SELECT r.CSP_ID, r.ASSIGNED_TECHNICIAN_ID, r.CREATED_AT
  FROM PROD_DB.CSP_TAS_SERVICE_CSP_TAS_SERVICE.RESTORE_EXECUTION_CANDIDATES r
  WHERE r._FIVETRAN_ACTIVE AND r.ASSIGNED_TECHNICIAN_ID IS NOT NULL AND r.CSP_ID IN (SELECT csp_id FROM csps)),
nov AS (
  SELECT t.csp_id, COUNT(DISTINCT t.uid) nov_techs
  FROM tasks t JOIN ex e ON e.uid = t.uid AND e.ROLE = 'TECHNICIAN'
  WHERE DATEADD(minute, 330, t.CREATED_AT) >= '2026-11-01' AND DATEADD(minute, 330, t.CREATED_AT) < '2026-12-01'
  GROUP BY 1),
techs AS (  -- every active Technician of the CSP + tasks given in the window (0 = added but not counted yet)
  SELECT e.csp_id, e.uid, COALESCE(e.FIRST_NAME, 'टेक्नीशियन') name,
         COUNT(IFF(t.CREATED_AT >= c.win_start, 1, NULL)) tasks
  FROM ex e JOIN csps c ON c.csp_id = e.csp_id
  LEFT JOIN tasks t ON t.uid = e.uid AND t.csp_id = e.csp_id
  WHERE e.ROLE = 'TECHNICIAN' AND (e.USER_STATUS = 'ACTIVE' OR t.CREATED_AT >= c.win_start)
  GROUP BY 1, 2, 3),
tagg AS (SELECT csp_id, ARRAY_AGG(OBJECT_CONSTRUCT('name', name, 'tasks', tasks)) WITHIN GROUP (ORDER BY tasks DESC) techs FROM techs GROUP BY 1)
SELECT c.csp_id,
  COALESCE(n.nov_techs, 0) nov_techs,
  COALESCE(g.techs, ARRAY_CONSTRUCT())::string techs,
  COALESCE(k.offered, 0) offered, COALESCE(k.completed, 0) completed, COALESCE(k.open, 0) open,
  COALESCE(k.declined, 0) declined, COALESCE(k.timed_out, 0) timed_out, COALESCE(k.cust_cancelled, 0) cust_cancelled
FROM csps c LEFT JOIN nov n ON n.csp_id = c.csp_id LEFT JOIN counted k ON k.csp_id = c.csp_id LEFT JOIN tagg g ON g.csp_id = c.csp_id
ORDER BY 1
