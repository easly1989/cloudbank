-- One fling: how the screen showed the app's frames while the list moved. Of the rate only the first second counts,
-- since a fling can go on for longer in one app than in the other. measure.sh puts the app's id in the place of APP.
-- A page's frames are here too: Android's WebView draws inside the app's own frame (README.md, "Frames").
WITH mine AS (
  SELECT DISTINCT surface.display_frame_token, surface.present_type, screen.ts + screen.dur AS shown
  FROM actual_frame_timeline_slice surface
  JOIN actual_frame_timeline_slice screen
    ON screen.display_frame_token = surface.display_frame_token AND ifnull(screen.surface_frame_token, 0) = 0
  WHERE surface.layer_name LIKE '%APP/%' AND screen.dur > 0 AND surface.present_type != 'Dropped Frame'
), near AS (
  SELECT *, shown - lag(shown) OVER (ORDER BY shown) AS before, lead(shown) OVER (ORDER BY shown) - shown AS after FROM mine
), moving AS (
  SELECT * FROM near WHERE min(ifnull(before, 1e9), ifnull(after, 1e9)) < 0.25e9 -- a frame on its own is no fling
), second AS (
  SELECT shown, present_type, shown - lag(shown) OVER (ORDER BY shown) AS wait
  FROM moving WHERE shown < (SELECT min(shown) FROM moving) + 1e9
)
SELECT
  round((count(DISTINCT shown) - 1) * 1e9 / (max(shown) - min(shown)), 1) AS rate,
  round(100.0 * sum(present_type LIKE 'Late%') / count(*), 1) AS late,
  round(max(wait) / 1e6, 1) AS longest_wait,
  (SELECT (max(shown) - min(shown)) / 1000000 FROM moving) AS moved
FROM second;
