# Go-live checklist

## Before the call (you, 20 minutes)
1. Install the Fly CLI: https://fly.io/docs/flyctl/install/ then run `fly auth login` (add a card to the Fly account).
2. In this folder run `./deploy.sh`. Answer the questions (defaults are fine; set the monthly cap and the import rate you agreed with the client).
3. It prints the live address, the login email and a one-time password. Open the address and sign in.
4. Account tab: change the password.
5. Add one test item, print its label on the client's actual printer, scan it with a phone, sell it. Delete the test item (if you sold the test item it counts as one sale; credit it on their invoice).

## On the call with the client (30 minutes)
1. Have them export their inventory from the old app as a CSV.
2. Add stock → Import a file → drop the CSV. Check the column matches, press Check the import, read the summary, press Import.
3. Print the labels (Print N labels). Stick one on each box as you go.
4. Show Register: scan a box, enter the sale price, confirm. Show Inventory for bought, sold and profit.
5. Add their phone to the home screen. Add staff logins under Account → Team.
6. Show Backup (weekly download).

## Every month
Account tab → Usage: copy the total, invoice the client. The Details link gives the sales CSV, split into sold in the app and imported.

## Costs
Hosting is about $4.54 a month on Fly (512 MB machine plus 1 GB disk, per fly.io/pricing). Invoices under $5 are waived by Fly. The $1 per item sold you charge covers it many times over.
