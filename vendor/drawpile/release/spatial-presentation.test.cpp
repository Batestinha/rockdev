// Exercises the actual patched native presentation cache and label placement.
// Build with Qt6Gui and -I <integrated-source>/src/desktop, then run offscreen.
#include "topomare/routepresentation.h"
#include <QGuiApplication>
#include <QFontMetricsF>
#include <cassert>
#include <iostream>
using topomare::RoutePresentation;
static QImage line(int x, int bottom=360) {
  QImage image(440,420,QImage::Format_ARGB32);image.fill(Qt::transparent);
  QPainter painter(&image);painter.setPen(QPen(QColor("#ff00e3"),4,Qt::DashLine));
  painter.drawLine(x-30,70,x,bottom);return image;
}
static int refresh(RoutePresentation &route,const QImage &image,int revision) {
  return route.refresh(image.size(),{quintptr(revision)},[&](int,int){return RoutePresentation::Identity{quintptr(revision)};},[&](const QRect &r){return image.copy(r);});
}
int main(int argc,char **argv) {
  QGuiApplication app(argc,argv);assert(argc==2);
  RoutePresentation left,right;
  QImage a=line(100),b=line(150);
  assert(refresh(left,a,1)>0&&refresh(right,b,1)>0);
  assert(left.visible()&&right.visible()&&left.anchor().x()<right.anchor().x());
  assert(qAlpha(a.pixel(left.anchor().toPoint()))>0);
  assert(refresh(left,a,1)==0); // Idle repaint reuses native tiles.
  a=line(220);assert(refresh(left,a,2)>0);
  assert(left.anchor().x()>right.anchor().x()); // Moving crosses its neighbour.
  a=line(120,280);assert(refresh(left,a,3)>0);
  assert(left.anchor().x()<right.anchor().x()&&left.anchor().y()<300); // Erase/redraw changes the start.
  a=line(220);refresh(left,a,4);assert(left.anchor().x()>right.anchor().x()); // Undo restoration.
  QImage empty(a.size(),a.format());empty.fill(Qt::transparent);
  refresh(left,empty,5);assert(!left.visible());
  a=line(100);refresh(left,a,6);
  // A disconnected bottom row must anchor on real ink, never its empty average.
  QImage split(a.size(),a.format());split.fill(Qt::transparent);split.setPixel(90,380,qRgb(255,0,227));split.setPixel(130,380,qRgb(255,0,227));
  RoutePresentation disconnected;refresh(disconnected,split,1);assert(disconnected.anchor()==QPointF(90,380));
  QVector<QPointF> own,other;left.collectInk(own,1);right.collectInk(other,1);
  assert(own.size()<=480&&other.size()<=480);
  QImage preview(a.size(),QImage::Format_ARGB32);preview.fill(QColor("#ddddcf"));
  QPainter p(&preview);left.paint(p);right.paint(p);
  QFont font("sans-serif",18,QFont::Bold);p.setFont(font);QFontMetricsF metrics(font);
  QVector<QRectF> occupied;
  for(int i=0;i<2;i++){
    const auto &route=i?right:left;const auto &ink=i?other:own;const auto &peer=i?own:other;
    const auto label=RoutePresentation::placeLabel(route.anchor(),ink,peer,occupied,metrics.horizontalAdvance(QString::number(i+12)),metrics.ascent(),metrics.descent(),preview.width(),preview.height());
    for(const auto &point:ink)assert(!label.bounds.contains(point));
    for(const auto &point:peer)assert(!label.bounds.contains(point));
    for(const auto &box:occupied)assert(!label.bounds.intersects(box));
    assert(QLineF(label.bounds.center(),route.anchor()).length()<60);
    occupied.append(label.bounds);p.setPen(QColor("#a00090"));p.drawText(label.baseline,QString::number(i+12));
  }
  p.end();assert(preview.save(argv[1]));
  std::cout<<"{\"passed\":true,\"checks\":[\"actual-pixel-start\",\"move-across-neighbour\",\"erase-start\",\"undo\",\"empty-layer\",\"separated-ink\",\"nearby-labels-off-lines\",\"idle-cache-reuse\"]}\n";
}
