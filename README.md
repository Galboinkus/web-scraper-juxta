# juxta-web-scraper
This is a Typescript web scraper script used for recovering Juxta Commons sites for The Scholarly Editing Journal. 

Juxta Commons is a free, open-source application digital humanities tool that is used for comparing and collating multiple versions (witnesses) of a text/manuscript to indicate the differences.

Manuscript comparison links:
- https://scholarlyediting.org/2015/editions/juxta/doni/side-by-side.html
- https://scholarlyediting.org/2015/editions/juxta/swayze/side-by-side.html
- https://scholarlyediting.org/2013/editions/juxta/sunsetwings/base-10.html

**Main Issue:**
Currently, https://www.juxtacommons.org has been taken over by an external organization and has lost many of its collations and sources. In some of the archive editions, Scholarly Editing Journal contained hyperlinks leading to the dead Juxta links. Data of the comparisons are recovered, but it formatted as a txt/XML files. The main goal of this web scraper script is to recover the original site of the dead Juxta links Scholarly Editing Journal uses.


**Juxta Desktop Application:**
Juxta has its own application called Juxta Desktop that can be set up locally in a machine (https://github.com/performant-software/juxta-desktop/tree/master). This application is used to host the Juxta site on the local machine and used the scraper script to retrieve the raw HTML, CSS, and Javascript files.


**Approaches:**
Before creating the web scraper, I had two previous Minimum Viable Products proposals to recover the dead Juxta links:
- Wayback Machine: Using the [Wayback Machine](http://wayback.archive.org/), old snapshots of Juxta Commons can be recovered, which it could have served a viable replacement for the dead links. However, not all of the external links Scholarly Editing uses had previous snapshots.
- Creating a static page from scratch: Since the data was already recovered, the comparisons can be easily implemented into a simple HTML page. However, with the purpose of digital preservation in mind, this product wouldn't be viable as this won't fully 100% replicate the original Juxta site due to complexity and time constraints I had this semester.

**What is in this Repo:**
- Typescript Web Scraper
- README

**Notes:**
The typescript was created with the assistance of AI.

# **For the Reviewer:**
Please take a look at this [commit](https://github.com/Galboinkus/web-scraper-juxta/commit/abaca5ed595b93ffef3027f7bd93ad3989eb91a3):
You can make any comments about the scripts, my approaches I mentioned in the README, or just how the Juxta links generally look in Scholarly Editing Journal.
