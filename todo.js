/**
* ╔════════════════════════════════════════════╗
* ║ TODOs                                      ║
* ╚════════════════════════════════════════════╝
* - move buttons to header after date
* - I need the delete selected button to add checkboxes to each booked slot on Babbel's UI, then user can select which ones to delete and hit submit delete
* have button for delete day (trash can icon next to each day)
* button for delete week which we already have, but I perhaps need to add it next to add selected button in header
* delete month button which needs to move to the earliest possible day in the month (not before the present day) and delete all slots from there to the end of the month
    > I can't remember if babbel prevents us from deleting on the current day or in the next 24 hours too... will need to investigate this and figure it out
- I'm going to add another button to the Babbel header that allows me to open the slot selector. I think the clear selection button needs to be in the slot selector popup. I'll call the new button "weekly template"
- when the template/slot selector opens and you select everything, there should be a button in the window that allows you to add the classes, but when you press this button, it needs to hide the slot selector window and then start adding the classes so that the slot selector window doesn't get in the way of clicking
- you need to fix the transparency of the slot selector calendar column header row because it's not good ux when the coloured slots appear behind it
 */

/**
 * ================================================
 * P0 - CRITICAL
 * ================================================

 */

/**
 * ================================================
 * P1 - IMPORTANT
 * ================================================
 * - When opening the slot selector, make it pop out into a fairly large window that fits everything
 * - Add delete button on Babbel UI that allows you to select the slots you want to delete and will run after hitting "submit delete"
 *   - Ability to show blocked out slots when it's booked on Cambly or private (will need to persist across sessions)
 */

/**
 * ================================================
 * P2 - NICE TO HAVE
 * ================================================

 * - Stop button to stop adding or deleting classes mid-process
 * - Ability to add selection to the entire month, not just one week at a time (will need to click "next week" arrow button)
 *  * - Why does GUI get in the way of clicking now?
 */

/**
 * ================================================
 * P3 - FUTURE
 * ================================================
 * [Items to be added]
 */

/**
 * ╔════════════════════════════════════════════╗
 * ║ COMPLETED TODOS                            ║
 * ╚════════════════════════════════════════════╝
 * - Doesn't work for other weeks
 * - Selection needs to persist across browser sessions
 *   - It appears to work, but not sure after restart computer
 *   - Will need a DB if I want this to work across Cambly, Babbel and Google
 * 
 * version 14: 
 *  * - Handle partial weeks (first and last week of the month)
 * 
 * version 15:
 *  * - Handle slots that are already booked on Babbel by ignoring the slot selector for those slots
 */