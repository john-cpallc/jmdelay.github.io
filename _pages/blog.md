---
permalink: /blog/
title: "Case Studies"
excerpt: "Decision-oriented examples of ops decisions, workflow bets, and where operator time or cash gets stuck—and what to do about it."
layout: single
author_profile: true
---

These are outcome and decision-clarity examples — not a data-science portfolio. Each one shows a real operating decision and what an operator could do about it.

If you're wondering whether this kind of work fits your situation, take the [Leak Check](/leak-check/) or [start with an Ops/AI Opportunity Audit](/audit/).

{% for post in site.posts %}
## [{{ post.title }}]({{ post.url }})
**{{ post.date | date: "%B %d, %Y" }}**  
{{ post.excerpt | markdownify }}

{% endfor %}
