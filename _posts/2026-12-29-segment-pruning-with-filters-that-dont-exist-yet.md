---
title: "Segment pruning with filters that don't exist yet"
description: "How ParadeDB joins and Top-K queries work out, while they are running, which parts of an index they never need to read."
date: 2026-12-29 12:00:00 +0530
tags: [postgres, rust, performance, paradedb]
diagrams: true
figure: grid
image: /assets/img/segment-pruning-cover.png
---

![Each square is a segment. Most are cut away before they are ever read.](/assets/img/segment-pruning-cover.png)

The fastest way to read data is to prove you don't need it.

[ParadeDB](https://github.com/paradedb/paradedb) is a Postgres extension for search and analytics. I recently [added dynamic segment pruning](https://github.com/paradedb/paradedb/pull/7990) to it: skipping parts of an index using filters that only appear once the query is running.

In the best cases, joins got about 6x faster. This post covers how it works, which queries benefit, and where it doesn't help.

## What is segment pruning?

Many data systems store data in chunks and keep a few statistics about each one, such as the smallest and largest value in a column. Parquet files have row groups, Snowflake has micro-partitions, and Postgres' own BRIN indexes summarise ranges of blocks.

Search engines call their chunks *segments*. The name is used by Lucene, the library behind Elasticsearch, and by Tantivy, the Rust library ParadeDB builds on. Each segment covers a slice of the table's rows:

<div class="viz" data-viz="split"><p>Diagram: a table of nine orders is split into three segments of three rows. Segment 1 has customer ids from 7 to 93, segment 2 from 305 to 377, and segment 3 from 501 to 600. Each segment stores its own min and max.</p></div>

The min and max are enough to rule a segment out. If a segment holds customers 501 to 600 and the query wants customer 42, there is no reason to open it.

Drag the filter below. A segment is read only if its bar touches the shaded range.

<div class="viz" data-viz="ranges"><p>Interactive diagram: twelve segments drawn as min to max ranges. Only segments that overlap the filter are read. When rows are inserted in order, few overlap. When they are inserted at random, all of them do.</p></div>

Try the *Random* setting. Pruning only works when nearby values are stored together. Tables that grow over time often have this for free, because ids and timestamps go up as rows are added.

Pruning also has to be safe. A segment is skipped only when its statistics prove that no row can match. If there is any doubt, it is read as usual.

## What is dynamic pruning?

Sometimes the filter is written in the query. With `WHERE customer_id = 42`, the database can compare 42 with every segment's min and max before it reads anything. That is *static* pruning.

Other filters only appear while the query runs. *Dynamic* pruning uses those to skip segments too. The most common source is a join:

```sql
SELECT count(*)
FROM orders o
JOIN customers c ON o.customer_id = c.id
WHERE c.region ||| 'nz';
```

Nothing here filters `orders` directly. Only a few of its rows matter, but which ones depends on what is in `customers`, and nobody knows that until the query runs.

A hash join does find out early, though. It reads the smaller table first, and by the end of that step it has every key that could possibly match. DataFusion, the engine ParadeDB uses to run joins, sends those keys to the other side as a *dynamic filter*.

Step through it, then try a different region:

<div class="viz" data-viz="join"><p>Interactive diagram: a hash join reads customers, turns the matching ids into a filter on orders, and checks each segment's min and max against it. Only segments that could contain a listed id are opened.</p></div>

### Checking a segment without opening it

The filter talks about rows, but before opening a segment we only know its min and max. So the question has to change from "does this row match?" to "could any row in here match?"

DataFusion already has a tool for this, called `PruningPredicate`, which it uses to skip parts of Parquet files. It rewrites each condition in terms of min and max. For region `nz`, whose customers are 510, 512 and 515, the range part becomes:

```text
customer_id >= 510   becomes   max(customer_id) >= 510
customer_id <= 515   becomes   min(customer_id) <= 515
```

Both must hold for a segment to be worth opening:

| Segment | max >= 510? | min <= 515? | Result |
|---|---|---|---|
| 1 to 500 | no | yes | skip |
| 501 to 1000 | yes | yes | read |
| 1001 to 1500 | yes | no | skip |

ParadeDB asks this just before it opens each segment. By then the join has finished reading `customers`, so the filter is ready. Skipped segments show up in `EXPLAIN ANALYZE` as `segments_pruned_dynamic`.

## Where it helps

### Joins on neighbouring keys

```sql
SELECT count(*)
FROM orders o
JOIN customers c ON o.customer_id = c.id
WHERE c.region ||| 'nz';   -- customers 510, 512 and 515
```

The three customers sit close together, so their orders land in one segment. The rest are never opened:

<div class="viz" data-viz="compare" data-case="neighbours"><p>Diagram: without pruning, all four segments are read. With pruning, only the one holding customers 501 to 1000 is read.</p></div>

In the benchmark below, a join like this went from 40.1 ms to 6.6 ms.

### Joins on time

Timestamps are often the best case, because most tables grow in time order:

```sql
SELECT count(*)
FROM orders o
JOIN picks p ON o.created_at = p.ts
WHERE p.tag ||| 'pick';
```

<div class="viz" data-viz="compare" data-case="timestamp"><p>Diagram: orders split into one segment per year from 2024 to 2027. All picked timestamps are in November 2025, so only the 2025 segment is read.</p></div>

Text keys work too, as long as nearby values are stored together.

### Joins on scattered keys

```sql
SELECT count(*)
FROM orders o
JOIN customers c ON o.customer_id = c.id
WHERE c.region ||| 'uk';   -- customers 120 and 1720
```

These two customers are far apart. The range 120 to 1720 touches every segment, so on its own it rules nothing out. But the filter carries the list of ids as well:

```text
customer_id >= 120 AND customer_id <= 1720
AND customer_id IN (120, 1720)
```

No segment in the middle holds 120 or 1720, so the list skips them:

<div class="viz" data-viz="compare" data-case="scattered"><p>Diagram: using only the range 120 to 1720, all four segments are read. Using the range and the list, only the first and last are read.</p></div>

This works for up to 5,000 keys. Above that, the join sends a hash table instead of a list. A hash table can say whether 742 is a key, but not whether any key falls between 501 and 1000, so only the range is left to skip segments with.

### Top-K over a filtered set

A Top-K query asks for the first few rows in some order. Its filter comes from the rows it has already found:

```sql
SELECT id, title
FROM orders
WHERE customer_id IN (SELECT id FROM customers WHERE region ||| 'nz')
ORDER BY title DESC
LIMIT 3;
```

Once it has 3 rows, only a title better than the third can change the answer. That cutoff doesn't exist at the start, and it rises as better rows turn up. Titles are shown as plain numbers:

<div class="viz" data-viz="compare" data-case="topk"><p>Diagram: without pruning, all four segments are read. With pruning, titles 301 to 400 are read, which sets the cutoff to 391. Titles 101 to 200 are skipped. Titles 601 to 700 are read, raising the cutoff to 691. Titles 401 to 500 are then skipped.</p></div>

Look at the last segment. With the first cutoff, 391, it would have been read. By the time the scan gets there, the cutoff is 691 and it can be skipped. This is why the check happens just before each segment, and not once at the start. Some sorted scans are the exception: they check once, at the start.

The order in which segments are read changes how much can be skipped. Try it with 8 of them:

<div class="viz" data-viz="topk"><p>Interactive diagram: a Top-K scan reads segments one at a time. The third-best value so far becomes a cutoff, and segments that cannot beat it are skipped. Reading the best segment first skips the other seven.</p></div>

If the best rows are in the segments read last, most of the work is done before the cutoff is any use. *Best first* reads the most promising segment first. ParadeDB doesn't do that here yet, but it is the obvious next step.

## Where it doesn't help

### Every segment has a match

If the join keeps every customer, every segment holds rows we need. Nothing can be skipped, and the checks are pure cost: 67.0 ms became 69.0 ms.

### Rows are stored in random order

When rows arrive in no particular order, every segment holds a bit of everything. Even a single customer falls inside every min and max:

<div class="viz" data-viz="compare" data-case="random"><p>Diagram: four segments whose customer ids span almost the whole range from 1 to 2000. Customer 512 could be in any of them, so all four are read.</p></div>

In the benchmark, every query on shuffled rows moved by about 5% or less in either direction.

### The skipped segments were already cheap

Pruning saves the work a segment would have cost. Sometimes that is close to nothing:

- **A few keys in large segments.** When a segment has 200,000 rows and we want 51 customers, ParadeDB doesn't check every row. It looks each customer up in the index, like using the index at the back of a book. A segment without those customers costs only 51 quick lookups, so skipping it saves almost nothing: 2.6 ms without pruning, 2.7 ms with it.
- **Thousands of neighbouring keys.** For a join with 40,000 customers, the range of ids is also part of the index search, which finds nothing to read in segments outside it. Pruning skips 224 of 280 segments, but they were already almost free: 18.4 ms became 20.0 ms.

<div class="viz" data-viz="share"><p>Diagram: with 40,000 customers, both runs read 56 of 280 segments. With every customer matching, both runs read all 280.</p></div>

### Queries it doesn't cover

**Single-table `ORDER BY ... LIMIT`.** This runs through a separate Top-K path that doesn't produce these filters:

```sql
SELECT id, title
FROM orders
WHERE note ||| 'refund'
ORDER BY title DESC
LIMIT 10;
```

**Joins answered by a rank join.** ParadeDB may choose this for a sorted join with a small limit. The filter is replaced with a new set of keys on every lookup, so a segment ruled out once may be needed later:

```sql
SELECT o.id, o.created_at
FROM orders o
JOIN customers c ON o.customer_id = c.id
WHERE c.region ||| 'nz'
ORDER BY o.created_at DESC
LIMIT 10;
```

## Results

The join queries run on 2 million orders from 200,000 customers. These tables were loaded in order and split into many small segments, which is the best case for pruning. Everything below was measured on PostgreSQL 19 with one client and no parallel workers. Rank join was turned off for the Top-K queries.

<div class="viz" data-viz="bars" markdown="1">

| Query | Segments skipped | Pruning off | Pruning on |
|---|---|---|---|
| Join, 51 neighbouring customers | 279 of 280 | 40.1 ms | 6.6 ms |
| Join on a timestamp | 279 of 280 | 38.6 ms | 6.5 ms |
| Join, 50 scattered customers | 230 of 280 | 45.4 ms | 15.3 ms |
| Top-K, `title ASC` | 79 of 80 | 68.0 ms | 12.8 ms |
| Top-K, `title DESC` | 69 of 80 | 78.2 ms | 32.1 ms |
| Join, 40,000 customers | 224 of 280 | 18.4 ms | 20.0 ms |
| Join, every customer matches | 0 of 280 | 67.0 ms | 69.0 ms |

</div>

<details class="queries" markdown="1">
<summary>Show the queries</summary>

```sql
-- Join, 51 neighbouring customers ('nz' is customers 51000 to 51050)
SELECT count(*) FROM orders o JOIN customers c ON o.customer_id = c.id
WHERE c.region ||| 'nz';

-- Join on a timestamp (50 consecutive minutes)
SELECT count(*) FROM orders o JOIN picks p ON o.created_at = p.ts
WHERE p.tag ||| 'pick';

-- Join, 50 scattered customers (every 4,000th)
SELECT count(*) FROM orders o JOIN picks p ON o.customer_id = p.cid
WHERE p.tag ||| 'pick';

-- Top-K, title ASC (and the same with DESC)
SELECT o.id, o.title FROM orders o
WHERE o.customer_id IN (SELECT id FROM customers WHERE region ||| 'other')
ORDER BY o.title ASC LIMIT 10;

-- Join, 40,000 customers
SELECT count(*) FROM orders o JOIN customers c ON o.customer_id = c.id
WHERE c.region ||| 'other' AND c.id BETWEEN 1 AND 40000;

-- Join, every customer matches ('other' is everyone outside 'nz')
SELECT count(*) FROM orders o JOIN customers c ON o.customer_id = c.id
WHERE c.region ||| 'other';
```

</details>

The last two are slightly slower, for the reasons above: there was little or nothing left to save.

With default index settings, the same 2 million rows end up in just 10 segments, and the gains are smaller:

<div class="viz" data-viz="bars" markdown="1">

| Query | Segments skipped | Pruning off | Pruning on |
|---|---|---|---|
| Join, 51 neighbouring customers | 6 of 10 | 2.6 ms | 2.7 ms |
| Join, newest 5% of customers | 6 of 10 | 11.1 ms | 11.2 ms |
| Top-K, `title ASC` | 8 of 10 | 66.8 ms | 41.3 ms |
| Top-K, `title DESC` | 6 of 10 | 151.7 ms | 136.7 ms |

</div>
