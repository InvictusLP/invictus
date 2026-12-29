-- The input consists of checked, ordered manager logs with header timestamps and the minimal position reference.
-- A transfer starts a new ownership interval. Each amount leg has its own running released principal.
WITH logs AS (
  SELECT * FROM jsonb_to_recordset($1::text::jsonb) AS l(
    position_ref text,block bigint,idx int,tx text,at_s bigint,event text,sender text,receiver text,a0 numeric,a1 numeric)
), numbered AS (
  SELECT *,count(*) FILTER (WHERE event='Transfer') OVER (
    PARTITION BY position_ref ORDER BY block,idx) AS stretch FROM logs
), changes AS (
  SELECT *,lead(at_s) OVER (PARTITION BY position_ref ORDER BY stretch) AS closed
  FROM numbered WHERE event='Transfer'
), held AS (
  SELECT position_ref,stretch,at_s AS opened,closed,sender=repeat('0',40) AS minted
  FROM changes WHERE receiver=$2 AND sender<>$2
), events AS (
  SELECT e.*,h.minted,
    count(*) FILTER (WHERE event='IncreaseLiquidity' AND (a0>0 OR a1>0)) OVER (
      PARTITION BY position_ref,stretch ORDER BY block,idx) AS deposits
  FROM numbered e JOIN held h USING(position_ref,stretch) WHERE event<>'Transfer'
), legs AS (
  SELECT e.*,side,amount,sum(CASE event WHEN 'Collect' THEN amount WHEN 'DecreaseLiquidity' THEN -amount ELSE 0 END)
    OVER (PARTITION BY position_ref,stretch,side ORDER BY block,idx) AS net
  FROM events e CROSS JOIN LATERAL (VALUES (0,e.a0),(1,e.a1)) t(side,amount) WHERE amount>0
), amounts AS (
  SELECT *,CASE event WHEN 'IncreaseLiquidity' THEN amount WHEN 'DecreaseLiquidity' THEN -amount
    ELSE -greatest(0,net-greatest(0,max(net) OVER (PARTITION BY position_ref,stretch,side
        ORDER BY block,idx ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING))) END AS delta,
    CASE event WHEN 'IncreaseLiquidity' THEN CASE WHEN minted AND deposits=1 THEN 'open' ELSE 'add' END
      WHEN 'DecreaseLiquidity' THEN 'remove' ELSE 'claim' END AS kind
  FROM legs
)
SELECT h.position_ref,h.opened,h.closed,
  coalesce(jsonb_agg(jsonb_build_object('kind',a.kind,'token',a.side,'amount',a.delta::text,
    'block',a.block::text,'idx',a.idx,'tx',a.tx,'at_s',a.at_s) ORDER BY a.block,a.idx,a.side)
    FILTER (WHERE a.delta<>0),'[]'::jsonb) AS moves
FROM held h LEFT JOIN amounts a USING(position_ref,stretch)
GROUP BY h.position_ref,h.stretch,h.opened,h.closed ORDER BY h.opened,h.position_ref,h.stretch
