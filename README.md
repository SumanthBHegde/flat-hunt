# Flat hunt

A web app for Android that tracks the streets you have covered and the to-let boards you found.

## Put it online with GitHub Pages
1. Create a public repository, for example `flat-hunt`.
2. Upload every file from this folder to the top level of the repository.
3. Open Settings > Pages, choose "Deploy from a branch", pick `main` and `/ (root)`, and save.
4. After a minute or two, open the address shown there in Chrome on your phone.
5. In Chrome's menu, choose "Add to Home screen", then "Install".

The repository holds only the app. Routes, phone numbers and notes stay on your phone and in links you send.

## Good to know
- GPS stops when the phone locks or another app is in front. The log shows any gap.
- Map pictures come from OpenStreetMap and need internet the first time you view an area.
- After changing a file, raise the number in `app-1` in `sw.js`.
