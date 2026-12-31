# Publishing to the AUR

This needs your own AUR account with an SSH key added to it. Run these on Arch,
from the folder that holds your copy of Xenon.

```bash
git clone ssh://aur@aur.archlinux.org/xenon-git.git aur-xenon
```

```bash
cp Xenon/packaging/PKGBUILD aur-xenon/ && cd aur-xenon && makepkg --printsrcinfo > .SRCINFO
```

```bash
git add PKGBUILD .SRCINFO && git commit -m "Add xenon-git" && git push
```

The `license` line says `custom` because the project has no licence file yet. The
AUR accepts that, but pick a licence before you publish if you want others to
reuse the code.
